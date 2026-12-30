import { type Database, schema } from "@ticketya/erp-db";
import { decimal, toAmount } from "@ticketya/erp-db/decimal";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, count, desc, eq, gte, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type BranchAccess, lockBranchRow } from "../lib/branch-access";
import { fail } from "../lib/errors";
import type { Write } from "../lib/write";
import type { VoidRequest } from "../schemas/purchases";
import type {
  PendingRefundQuery,
  PendingRefundsResponse,
  RecordRefundRequest,
  Refund,
  RefundListQuery,
  RefundResponse,
  RefundsResponse,
} from "../schemas/refunds";
import { SYMBOLS } from "./receivables";

const {
  branch,
  customerRefund,
  party,
  receivable,
  receivableCredit,
  registerSale,
  registerSaleDocument,
  salesDocument,
} = schema;
type Reader = Pick<Database, "select">;
/** The credit note, or the sale itself when it was undone. */
const source = alias(salesDocument, "source");

const NOT_FOUND = "No encontramos esta devolución.";
const CREDIT_NOT_FOUND = "No encontramos este dinero por devolver.";

const documentOf = ({ id, type, series, number }: typeof salesDocument | typeof source) => ({
  id,
  type,
  series,
  number,
});
const CREDIT = {
  creditId: receivableCredit.id,
  branchId: receivable.branchId,
  branchName: branch.name,
  customer: { id: party.id, name: party.name, docNumber: party.docNumber },
  sale: documentOf(salesDocument),
  source: documentOf(source),
  currency: receivable.currency,
};
const withNote = <T extends Record<"sale" | "source", Refund["sale"]>>({ source, ...row }: T) => ({
  ...row,
  creditNote: source.id === row.sale.id ? null : source,
});

const ofReceivable = and(
  eq(receivable.tenantId, receivableCredit.tenantId),
  eq(receivable.id, receivableCredit.receivableId),
);
const ofBranch = and(eq(branch.tenantId, receivable.tenantId), eq(branch.id, receivable.branchId));
const ofSale = and(eq(salesDocument.tenantId, receivable.tenantId), eq(salesDocument.id, receivable.documentId));
const ofSource = and(eq(source.tenantId, receivableCredit.tenantId), eq(source.id, receivableCredit.documentId));
const ofCustomer = and(eq(party.tenantId, receivable.tenantId), eq(party.id, receivable.customerId));
const ofCredit = and(
  eq(receivableCredit.tenantId, customerRefund.tenantId),
  eq(receivableCredit.id, customerRefund.creditId),
);

/** Not the day of the credit note: the money may go back before the note is issued, or issued again. */
const soldDate = sql<string>`(${salesDocument.soldAt} at time zone 'America/Lima')::date`;

/** What was already given back of a credit. */
const returned = sql<string>`coalesce((select sum(${customerRefund.amount}) from ${customerRefund}
  where ${customerRefund.tenantId} = ${receivableCredit.tenantId} and ${customerRefund.creditId} = ${receivableCredit.id}
    and ${customerRefund.voidedAt} is null), 0)::numeric(14, 2)`;

/**
 * Not money that the register handles: that of a sale void in TicketYa was given back there, and that of one that stands
 * is still paid, whatever happened to its document.
 */
const notOfRegister = sql`not exists (select 1 from ${registerSaleDocument}
  join ${registerSale} on ${registerSale.tenantId} = ${registerSaleDocument.tenantId}
    and ${registerSale.id} = ${registerSaleDocument.registerSaleId}
  where ${registerSaleDocument.tenantId} = ${receivable.tenantId}
    and ${registerSaleDocument.documentId} = ${receivable.documentId}
    and (${registerSale.voidedAt} is not null or ${registerSale.documentId} is distinct from ${receivable.documentId}))`;

/** Money of customers that nobody gave back yet, the oldest first. */
export async function listPendingRefunds(
  db: Reader,
  tenantId: string,
  branches: BranchAccess,
  { branchId, customerId, creditId, page, pageSize }: PendingRefundQuery,
): Promise<PendingRefundsResponse> {
  const where = and(
    eq(receivableCredit.tenantId, tenantId),
    branches.where(receivable.branchId, branchId),
    customerId ? eq(receivable.customerId, customerId) : undefined,
    creditId ? eq(receivableCredit.id, creditId) : undefined,
    sql`${receivableCredit.toReturn} > ${returned}`,
    notOfRegister,
  );
  const [counted] = await db
    .select({ total: count() })
    .from(receivableCredit)
    .innerJoin(receivable, ofReceivable)
    .where(where);
  const rows = await db
    .select({ ...CREDIT, date: source.issueDate, soldDate, toReturn: receivableCredit.toReturn, returned })
    .from(receivableCredit)
    .innerJoin(receivable, ofReceivable)
    .innerJoin(branch, ofBranch)
    .innerJoin(salesDocument, ofSale)
    .innerJoin(source, ofSource)
    .leftJoin(party, ofCustomer)
    .where(where)
    .orderBy(asc(receivableCredit.createdAt), asc(receivableCredit.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  return {
    page,
    pageSize,
    total: counted?.total ?? 0,
    pending: rows.map((row) => ({
      ...withNote(row),
      pending: toAmount(decimal(row.toReturn).minus(decimal(row.returned))),
    })),
  };
}

/** Money given back. Never more than what the customer has in their favour for that credit. */
export async function recordRefund(w: Write, input: RecordRefundRequest): Promise<RefundResponse> {
  const { tx, tenantId, userId, branches, audit } = w;
  const { creditId, method, reference = null } = input;
  const amount = toAmount(input.amount);
  const today = toLimaDateString(new Date());
  const refundedDate = input.refundedDate ?? today;
  if (refundedDate > today) fail(400, "La fecha de la devolución no puede ser futura.");

  // Locked, so that two refunds at once cannot both fit in what is left.
  const mine = and(eq(receivableCredit.tenantId, tenantId), eq(receivableCredit.id, creditId));
  const [credit] = await tx.select().from(receivableCredit).where(mine).for("no key update");
  if (!credit) fail(404, CREDIT_NOT_FOUND);
  // After the lock: a query sees only what was saved when it starts.
  const [found] = await tx
    .select({
      branchId: receivable.branchId,
      currency: receivable.currency,
      soldDate,
      returned,
      pending: sql<boolean>`${notOfRegister}`,
    })
    .from(receivableCredit)
    .innerJoin(receivable, ofReceivable)
    .innerJoin(salesDocument, ofSale)
    .where(mine);
  if (!found) throw new Error("A credit has no document");
  branches.assertCanWrite(found.branchId, CREDIT_NOT_FOUND);
  if (refundedDate < found.soldDate) fail(409, "La devolución no puede ser anterior a la venta.");
  if (!found.pending) fail(409, "Este dinero es de una venta de caja: se devuelve en la caja.");
  const pending = decimal(credit.toReturn).minus(decimal(found.returned));
  if (pending.lte("0")) fail(409, "Este dinero ya se devolvió.");
  if (decimal(amount).gt(pending)) {
    const show = (value: string) => `${SYMBOLS[found.currency]} ${value}`;
    fail(409, `Quedan ${show(toAmount(pending))} por devolver: no puedes registrar ${show(amount)}.`);
  }

  const [row] = await tx
    .insert(customerRefund)
    .values({
      ...{ tenantId, branchId: found.branchId, creditId, amount, method, reference, refundedDate },
      createdBy: userId,
    })
    .returning();
  if (!row) throw new Error("The refund was not inserted");
  const refund = await getRefund(tx, tenantId, branches, row.id);
  const after = { ...row, ...namesOf(refund) };
  await audit({ action: "customer_refund.registered", entity: "customer_refund", entityId: row.id, after });
  return { refund };
}

/** The money is owed to the customer again. Nothing is erased. */
export async function voidRefund(w: Write, id: string, { reason }: VoidRequest): Promise<RefundResponse> {
  const { tx, tenantId, userId, branches, audit } = w;
  const before = await lockBranchRow(w, customerRefund, id, NOT_FOUND);
  if (before.voidedAt) fail(409, "Esta devolución ya está anulada.");
  const [row] = await tx
    .update(customerRefund)
    .set({ voidedAt: new Date(), voidedBy: userId, voidReason: reason })
    .where(and(eq(customerRefund.tenantId, tenantId), eq(customerRefund.id, id)))
    .returning();
  const refund = await getRefund(tx, tenantId, branches, id);
  const after = { ...row, ...namesOf(refund) };
  await audit({ action: "customer_refund.voided", entity: "customer_refund", entityId: id, before, after });
  return { refund };
}

/** For the audit log, which people read and search. */
const namesOf = ({ customer, sale, currency }: Refund) => ({
  currency,
  customer: customer?.name ?? null,
  document: `${sale.series}-${sale.number}`,
});

const refundsOf = (db: Reader) =>
  db
    .select({ row: customerRefund, ...CREDIT })
    .from(customerRefund)
    .innerJoin(receivableCredit, ofCredit)
    .innerJoin(receivable, ofReceivable)
    .innerJoin(branch, ofBranch)
    .innerJoin(salesDocument, ofSale)
    .innerJoin(source, ofSource)
    .leftJoin(party, ofCustomer);

function toResponse({ row, ...credit }: Awaited<ReturnType<typeof refundsOf>>[number]): Refund {
  const { id, amount, method, reference, refundedDate, createdAt, voidedAt, voidReason } = row;
  return {
    ...{ id, amount, method, reference, refundedDate, voidReason },
    ...withNote(credit),
    createdAt: createdAt.toISOString(),
    voidedAt: voidedAt?.toISOString() ?? null,
  };
}

export async function getRefund(db: Reader, tenantId: string, branches: BranchAccess, id: string): Promise<Refund> {
  const [found] = await refundsOf(db).where(
    and(eq(customerRefund.tenantId, tenantId), eq(customerRefund.id, id), branches.where(customerRefund.branchId)),
  );
  return toResponse(found ?? fail(404, NOT_FOUND));
}

/** The last ones given back first. */
export async function listRefunds(
  db: Reader,
  tenantId: string,
  branches: BranchAccess,
  { branchId, customerId, status, from, to, page, pageSize }: RefundListQuery,
): Promise<RefundsResponse> {
  const where = and(
    eq(customerRefund.tenantId, tenantId),
    branches.where(customerRefund.branchId, branchId),
    customerId ? eq(receivable.customerId, customerId) : undefined,
    status === "active" ? isNull(customerRefund.voidedAt) : undefined,
    status === "voided" ? isNotNull(customerRefund.voidedAt) : undefined,
    from ? gte(customerRefund.refundedDate, from) : undefined,
    to ? lte(customerRefund.refundedDate, to) : undefined,
  );
  const [counted] = await db
    .select({ total: count() })
    .from(customerRefund)
    .innerJoin(receivableCredit, ofCredit)
    .innerJoin(receivable, ofReceivable)
    .where(where);
  const rows = await refundsOf(db)
    .where(where)
    .orderBy(desc(customerRefund.refundedDate), desc(customerRefund.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  return { page, pageSize, total: counted?.total ?? 0, refunds: rows.map(toResponse) };
}
