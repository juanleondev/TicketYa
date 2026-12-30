import { type Database, schema } from "@ticketya/erp-db";
import { decimal, sum, toAmount } from "@ticketya/erp-db/decimal";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { type BranchAccess, lockBranchRow } from "../lib/branch-access";
import { fail } from "../lib/errors";
import type { Write } from "../lib/write";
import type {
  Collection,
  CollectionListQuery,
  CollectionResponse,
  CollectionSummary,
  CollectionsResponse,
  RecordCollectionRequest,
} from "../schemas/collections";
import type { VoidRequest } from "../schemas/purchases";
import { balanceOf, recordPayments, SYMBOLS } from "./receivables";

const { branch, collection, party, receivable, receivableCredit, receivablePayment, salesDocument } = schema;
type Reader = Pick<Database, "select">;

const NOT_FOUND = "No encontramos este cobro.";
const DOCUMENT_NOT_FOUND = "Comprobante no encontrado.";

/** For the audit log, which people read and search: who paid and what. */
const namesOf = ({ customer, documents }: Collection) => ({
  customer: customer.name,
  documents: documents.map(({ series, number, amount }) => `${series}-${number}: ${amount}`).join(", "),
});

/** Locks the customer, whose debt changes: always before the debts. Also one that is no longer a customer. */
async function holdDebtor({ tx, tenantId }: Write, id: string) {
  const [row] = await tx
    .select({ name: party.name, docNumber: party.docNumber })
    .from(party)
    .where(and(eq(party.tenantId, tenantId), eq(party.id, id)))
    .for("no key update");
  return row ?? fail(404, "Cliente no encontrado.");
}

/** The debts of some documents, locked in id order. */
async function lockDebts({ tx, tenantId }: Write, documentIds: string[]) {
  const debts = await tx
    .select()
    .from(receivable)
    .where(and(eq(receivable.tenantId, tenantId), inArray(receivable.documentId, documentIds)))
    .orderBy(asc(receivable.id))
    .for("no key update");
  const documents = await tx
    .select({
      id: salesDocument.id,
      series: salesDocument.series,
      number: salesDocument.number,
      soldAt: salesDocument.soldAt,
    })
    .from(salesDocument)
    .where(and(eq(salesDocument.tenantId, tenantId), inArray(salesDocument.id, documentIds)));
  const byId = new Map(documents.map((document) => [document.id, document]));
  return new Map(
    debts.map((debt) => {
      const document = byId.get(debt.documentId);
      if (!document) throw new Error("A debt has no document");
      return [debt.documentId, { debt, soldAt: document.soldAt, name: `${document.series}-${document.number}` }];
    }),
  );
}

/** Money from a customer, spread over the documents it pays. Never more than what each one owes. */
export async function recordCollection(w: Write, input: RecordCollectionRequest): Promise<CollectionResponse> {
  const { tx, tenantId, userId, branches, audit } = w;
  const { customerId, method, reference = null } = input;
  const now = new Date();
  const today = toLimaDateString(now);
  const receivedDate = input.receivedDate ?? today;
  if (receivedDate > today) fail(400, "La fecha del cobro no puede ser futura.");

  const customer = await holdDebtor(w, customerId);
  const debts = await lockDebts(
    w,
    input.documents.map(({ documentId }) => documentId),
  );
  const paying = input.documents.map(({ documentId, amount }) => {
    const found = debts.get(documentId) ?? fail(404, DOCUMENT_NOT_FOUND);
    // First of all: nothing is said about a document of a branch they cannot read.
    branches.assertCanWrite(found.debt.branchId, DOCUMENT_NOT_FOUND);
    return { ...found, amount: toAmount(amount) };
  });
  const { branchId, currency } = (paying[0] as (typeof paying)[number]).debt;
  for (const { debt, name, soldAt, amount } of paying) {
    if (debt.customerId !== customerId) fail(409, `${name} no es de "${customer.name}".`);
    if (debt.branchId !== branchId)
      fail(409, "Los comprobantes son de sucursales distintas: registra un cobro por cada una.");
    if (debt.currency !== currency)
      fail(409, "Hay comprobantes en soles y en dólares: registra un cobro por cada moneda.");
    // Not the day it was issued: a register without internet issues days after the sale.
    if (receivedDate < toLimaDateString(soldAt)) fail(409, `La venta de ${name} es posterior a la fecha del cobro.`);
    const balance = balanceOf(debt);
    if (decimal(balance).eq("0")) fail(409, `${name} ya no debe nada.`);
    if (decimal(amount).gt(decimal(balance))) {
      const show = (value: string) => `${SYMBOLS[currency]} ${value}`;
      fail(409, `${name} debe ${show(balance)}: no puedes cobrar ${show(amount)}.`);
    }
  }

  const total = toAmount(sum(paying.map(({ amount }) => amount)));
  const [row] = await tx
    .insert(collection)
    .values({ tenantId, branchId, customerId, currency, method, reference, receivedDate, total, createdBy: userId })
    .returning();
  if (!row) throw new Error("The collection was not inserted");
  await recordPayments(
    w,
    paying.map(({ debt, amount }) => ({
      receivableId: debt.id,
      collectionId: row.id,
      method,
      reference,
      amount,
      // Of another day only the date is known.
      paidAt: receivedDate === today ? now : new Date(`${receivedDate}T12:00:00-05:00`),
    })),
  );
  const saved = await getCollection(tx, tenantId, branches, row.id);
  const after = { ...row, ...namesOf(saved) };
  await audit({ action: "collection.registered", entity: "collection", entityId: row.id, after });
  return { collection: saved };
}

/** Undoes its payments with opposite ones, so that the documents owe again. Nothing is erased. */
export async function voidCollection(w: Write, id: string, { reason }: VoidRequest): Promise<CollectionResponse> {
  const { tx, tenantId, userId, branches, audit } = w;
  const [found] = await tx
    .select({ customerId: collection.customerId })
    .from(collection)
    .where(and(eq(collection.tenantId, tenantId), eq(collection.id, id), branches.where(collection.branchId)));
  if (!found) fail(404, NOT_FOUND);
  // The customer never changes, so it can be read before locking.
  await holdDebtor(w, found.customerId);
  const before = await lockBranchRow(w, collection, id, NOT_FOUND);
  if (before.voidedAt) fail(409, "Este cobro ya está anulado.");
  const payments = await tx
    .select()
    .from(receivablePayment)
    .where(and(eq(receivablePayment.tenantId, tenantId), eq(receivablePayment.collectionId, id)));
  await tx
    .select({ id: receivable.id })
    .from(receivable)
    .where(
      and(
        eq(receivable.tenantId, tenantId),
        inArray(
          receivable.id,
          payments.map(({ receivableId }) => receivableId),
        ),
      ),
    )
    .orderBy(asc(receivable.id))
    .for("no key update");
  // It would be owed again, although the customer already has that money in their favour.
  const credited = await tx.$count(
    receivableCredit,
    and(
      eq(receivableCredit.tenantId, tenantId),
      gt(receivableCredit.toReturn, "0"),
      inArray(
        receivableCredit.receivableId,
        payments.map(({ receivableId }) => receivableId),
      ),
    ),
  );
  if (credited > 0) {
    fail(
      409,
      "No puedes anular este cobro: parte de ese dinero ya está por devolver al cliente, por una nota de crédito o una anulación.",
    );
  }
  const voidedAt = new Date();
  await recordPayments(
    w,
    payments.map(({ id: reversesId, receivableId, method, reference, amount }) => ({
      receivableId,
      collectionId: id,
      reversesId,
      method,
      reference,
      amount: toAmount(decimal(amount).times("-1")),
      paidAt: voidedAt,
    })),
  );
  const [after] = await tx
    .update(collection)
    .set({ voidedAt, voidedBy: userId, voidReason: reason })
    .where(and(eq(collection.tenantId, tenantId), eq(collection.id, id)))
    .returning();
  const saved = await getCollection(tx, tenantId, branches, id);
  await audit({
    action: "collection.voided",
    entity: "collection",
    entityId: id,
    before,
    // They did not change, but without them nobody could tell which one was voided.
    after: { ...after, ...namesOf(saved) },
  });
  return { collection: saved };
}

const ofCustomer = and(eq(party.tenantId, collection.tenantId), eq(party.id, collection.customerId));
const ofBranch = and(eq(branch.tenantId, collection.tenantId), eq(branch.id, collection.branchId));

interface SummaryRow extends Pick<Collection, "customer" | "branchName"> {
  row: typeof collection.$inferSelect;
}
function toSummary({ row, customer, branchName }: SummaryRow) {
  const { id, branchId, currency, method, reference, receivedDate, total, createdAt, voidedAt, voidReason } = row;
  const summary: CollectionSummary = {
    ...{ id, branchId, branchName, customer, currency, method, reference, receivedDate, total, voidReason },
    createdAt: createdAt.toISOString(),
    voidedAt: voidedAt?.toISOString() ?? null,
  };
  return summary;
}
const SUMMARY = {
  row: collection,
  branchName: branch.name,
  customer: { id: party.id, name: party.name, docNumber: party.docNumber },
};

export async function getCollection(
  db: Reader,
  tenantId: string,
  branches: BranchAccess,
  id: string,
): Promise<Collection> {
  const [found] = await db
    .select(SUMMARY)
    .from(collection)
    .innerJoin(party, ofCustomer)
    .innerJoin(branch, ofBranch)
    .where(and(eq(collection.tenantId, tenantId), eq(collection.id, id), branches.where(collection.branchId)));
  if (!found) fail(404, NOT_FOUND);
  const documents = await db
    .select({
      id: salesDocument.id,
      type: salesDocument.type,
      series: salesDocument.series,
      number: salesDocument.number,
      amount: receivablePayment.amount,
      debt: receivable,
    })
    .from(receivablePayment)
    .innerJoin(
      receivable,
      and(eq(receivable.tenantId, receivablePayment.tenantId), eq(receivable.id, receivablePayment.receivableId)),
    )
    .innerJoin(
      salesDocument,
      and(eq(salesDocument.tenantId, receivable.tenantId), eq(salesDocument.id, receivable.documentId)),
    )
    .where(
      and(
        eq(receivablePayment.tenantId, tenantId),
        eq(receivablePayment.collectionId, id),
        isNull(receivablePayment.reversesId),
      ),
    )
    .orderBy(asc(salesDocument.issueDate), asc(salesDocument.series), asc(salesDocument.number));
  return {
    ...toSummary(found),
    documents: documents.map(({ debt, type, ...document }) => ({
      ...document,
      // Only a sale has a receivable: a credit note never does.
      type: type as Collection["documents"][number]["type"],
      balance: balanceOf(debt),
    })),
  };
}

/** The last ones received first. */
export async function listCollections(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { branchId, customerId, method, status, from, to, page, pageSize }: CollectionListQuery,
): Promise<CollectionsResponse> {
  const where = and(
    eq(collection.tenantId, tenantId),
    branches.where(collection.branchId, branchId),
    customerId ? eq(collection.customerId, customerId) : undefined,
    method ? eq(collection.method, method) : undefined,
    status === "active" ? isNull(collection.voidedAt) : undefined,
    status === "voided" ? isNotNull(collection.voidedAt) : undefined,
    from ? gte(collection.receivedDate, from) : undefined,
    to ? lte(collection.receivedDate, to) : undefined,
  );
  const [[counted], rows] = await Promise.all([
    db.select({ total: count() }).from(collection).where(where),
    db
      .select(SUMMARY)
      .from(collection)
      .innerJoin(party, ofCustomer)
      .innerJoin(branch, ofBranch)
      .where(where)
      .orderBy(desc(collection.receivedDate), desc(collection.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { page, pageSize, total: counted?.total ?? 0, collections: rows.map(toSummary) };
}
