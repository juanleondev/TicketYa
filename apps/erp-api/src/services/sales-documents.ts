import { type Database, newId, schema } from "@ticketya/erp-db";
import { decimal, sum, toAmount, toQuantity, toUnitPrice } from "@ticketya/erp-db/decimal";
import { isValidRuc, toLimaDateString } from "@ticketya/shared";
import { and, asc, desc, eq, gte, isNull, lte, not, notInArray, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { InvalidRequestError, parseRequest } from "../einvoicing/provider";
import { type IssueRequestInput, issueRequestSchema } from "../einvoicing/request";
import type { BranchAccess } from "../lib/branch-access";
import { isTooSmall, priceLines, totalsOf } from "../lib/document-amounts";
import { AmountError, fail } from "../lib/errors";
import { inSnapshot, lockRow } from "../lib/transaction";
import type { Write } from "../lib/write";
import { isServiceUnit, SUNAT_UNITS } from "../schemas/product-catalogs";
import {
  ANONYMOUS_LIMIT,
  type CreditNoteReason,
  INVALID_STATUSES,
  type IssueSalesDocumentRequest,
  type IssueSalesDocumentResponse,
  type SalesDocument,
  type SalesDocumentListQuery,
  type SalesDocumentSummary,
  type SalesDocumentsResponse,
  type SalesVoid,
} from "../schemas/sales-documents";
import { holdActiveBranch } from "./branches";
import { takeNumber } from "./document-series";
import { rateForOperation } from "./exchange-rates";
import { guidesOf, holdGuideLines, type InvoicedGuide } from "./guide-invoicing";
import { findIgvRate } from "./igv-rates";
import { normalize } from "./parties";
import { holdProducts } from "./products";
import {
  agreeCredit,
  balanceOf,
  type CreditRow,
  createReceivable,
  type InstalmentRow,
  isOwed,
  type PaymentRow,
  type ReceivableRow,
  settled,
} from "./receivables";
import { isRegisterMoney } from "./register-sale-money";
import { moveStock } from "./stock";

const {
  company,
  party,
  receivable,
  receivableCredit,
  receivableInstalment,
  receivablePayment,
  salesDocument,
  salesDocumentLine,
  salesVoid,
  warehouse,
} = schema;
export type SalesDocumentRow = typeof salesDocument.$inferSelect;
export type SalesDocumentLineRow = typeof salesDocumentLine.$inferSelect;
/** Everything saved of a document, its rows in order. */
export interface SavedDocument {
  document: SalesDocumentRow;
  lines: SalesDocumentLineRow[];
  /** What a credit note credits. Null in a sale. */
  affected: SalesDocumentRow | null;
  /** The last time somebody asked to void it. */
  lastVoid: typeof salesVoid.$inferSelect | null;
  /** Null in a credit note. */
  receivable: ReceivableRow | null;
  instalments: InstalmentRow[];
  payments: PaymentRow[];
  /** What its credit notes, or undoing it, did to its debt. */
  /** What left money to give back here, and not at a register. */
  creditRows: CreditRow[];
  /** Those it invoices, by number. */
  guides: InvoicedGuide[];
}

/** Longest code SUNAT accepts in a line. */
const MAX_CODE_LENGTH = 30;

export interface IssueOptions {
  /**
   * When the sale was made, if it was before: a register without internet. The document has today's date.
   * As the goods already left, nothing that changed since then stops it: the stock, a product or a branch
   * that was deactivated, or a customer that was deleted.
   */
  soldAt?: Date;
  /** False when the goods already left with something else that moved the stock, such as a despatch guide. */
  movesStock?: boolean;
}

/**
 * Issues a factura or a boleta: stock, number, document and lines, all or nothing. It is saved as
 * `pending`, which is the queue of the sending. The locks follow the order in "Stock" of the README.
 */
export async function issueSalesDocument(
  w: Write,
  input: IssueSalesDocumentRequest,
  { soldAt, movesStock = true }: IssueOptions = {},
): Promise<IssueSalesDocumentResponse> {
  const { tx, tenantId, userId } = w;
  const { branchId, type, currency } = input;
  // Before anything else, so that nobody learns from the errors what another branch has.
  w.branches.assertCanWrite(branchId);
  const late = soldAt !== undefined;

  const { guides, guideLines } = await holdGuideLines(w, input);
  const sellsNow = input.lines.flatMap(({ productId }) => productId ?? []);
  // Only what guides took out: like a late sale, nothing that was closed since then stops it.
  const alreadyLeft = late || (guides.length > 0 && sellsNow.length === 0);
  const products = await holdProducts(
    tx,
    tenantId,
    input.lines.flatMap(({ productId }, index) => productId ?? guideLines[index]?.productId ?? []),
    { includeInactive: !movesStock || late || guides.length > 0 },
  );
  // Already locked: only checks that they can be sold.
  if (guides.length > 0 && !late) await holdProducts(tx, tenantId, sellsNow, { includeInactive: !movesStock });
  const customer = input.customerId ? await holdCustomer(w, input.customerId, alreadyLeft) : null;
  if (type === "factura" && !(customer?.docType === "ruc" && isValidRuc(customer.docNumber))) {
    fail(409, "Para emitir una factura el cliente debe tener un RUC válido.");
  }
  const place = await holdActiveBranch(w, branchId, { includeInactive: alreadyLeft });

  const issuedAt = new Date();
  const issueDate = toLimaDateString(issuedAt);
  const igvRate = await findIgvRate(tx, tenantId, issueDate);
  if (!igvRate) fail(409, "Falta la tasa de IGV de hoy. Regístrala primero.");
  if (decimal(igvRate.percentage).eq("0")) fail(409, "La tasa de IGV de hoy es 0 %: con ella no se puede emitir.");
  const rate = await rateForOperation(tx, tenantId, { currency, date: issueDate });

  const copies = input.lines.map(({ description, unit = "NIU", quantity, unitPrice, ...line }, index) => {
    const sent = guideLines[index];
    const productId = line.productId ?? sent?.productId;
    const row = productId ? products.get(productId) : undefined;
    if (productId && !row) throw new Error("A product was not held");
    const own = sent
      ? {
          guideLineId: sent.id,
          productId: sent.productId,
          code: sent.code,
          sunatCode: sent.sunatCode,
          description: description ?? sent.description,
          unitName: sent.unitName,
          unitSunatCode: sent.unitSunatCode,
          igvType: row?.igvType ?? ("taxed" as const),
        }
      : row
        ? {
            productId: row.id,
            code: row.sku && row.sku.length <= MAX_CODE_LENGTH ? row.sku : String(row.code).padStart(6, "0"),
            sunatCode: row.sunatCode,
            description: description ?? row.name,
            unitName: row.unit.name,
            unitSunatCode: row.unit.sunatCode,
            igvType: row.igvType,
          }
        : {
            productId: null,
            code: null,
            sunatCode: null,
            description: description ?? "",
            unitName: SUNAT_UNITS[unit],
            unitSunatCode: unit,
            igvType: "taxed" as const,
          };
    return { ...own, quantity: toQuantity(quantity), unitPrice: toUnitPrice(unitPrice) };
  });
  const amounts = priceLines(copies, igvRate.percentage);
  const tooSmall = amounts.findIndex(isTooSmall);
  if (tooSmall >= 0) {
    throw new AmountError(`El importe de la línea ${tooSmall + 1} es demasiado pequeño para un comprobante.`);
  }
  const totals = totalsOf(amounts);
  if (!customer && currency === "USD") fail(409, "Una boleta en dólares necesita los datos del cliente.");
  if (!customer && decimal(totals.total).gt(ANONYMOUS_LIMIT)) {
    fail(409, `Una boleta de más de S/ ${ANONYMOUS_LIMIT} necesita los datos del cliente.`);
  }

  const exchangeRate = rate?.rate.sell ?? null;
  const agreed =
    input.payment.condition === "credit"
      ? await agreeCredit(w, customer, { issueDate, total: totals.total, exchangeRate }, input.payment, late)
      : [];

  const id = newId();
  const toMove = copies.flatMap(({ productId, unitSunatCode, quantity }, index) =>
    movesStock && productId && !guideLines[index] && !isServiceUnit(unitSunatCode)
      ? [{ productId, quantity, line: String(index + 1) }]
      : [],
  );
  let shortages: IssueSalesDocumentResponse["shortages"] = [];
  if (toMove.length > 0) {
    const warehouseId = await defaultWarehouse(w, branchId);
    ({ shortages } = await moveStock(
      w,
      { type: "sales_document", id, occurredAt: soldAt ?? issuedAt },
      toMove.map((line) => ({ ...line, warehouseId, reason: "sale" as const })),
      { alreadyHappened: late },
    ));
  }

  const { ruc, seriesId, series, number } = await takeNumber(w, branchId, type, { includeInactive: alreadyLeft });
  // `takeNumber` holds the company, so this is still the one of that RUC.
  const [issuer] = await tx.select().from(company).where(eq(company.tenantId, tenantId));
  if (!issuer) throw new Error("The company is missing");

  const [document] = await tx
    .insert(salesDocument)
    .values({
      id,
      tenantId,
      branchId,
      type,
      seriesId,
      series,
      number,
      issuedAt,
      issueDate,
      soldAt: soldAt ?? issuedAt,
      issuedBy: userId,
      issuerRuc: ruc,
      ...issuerCopies(issuer, place),
      customerId: customer?.id,
      customerDocType: customer?.docType,
      customerDocNumber: customer?.docNumber,
      customerName: customer?.name,
      customerAddress: customer?.address,
      currency,
      exchangeRate,
      igvPercentage: igvRate.percentage,
      ...totals,
      paymentCondition: input.payment.condition,
      movesStock: movesStock && !(guides.length > 0 && toMove.length === 0),
    })
    .returning();
  if (!document) throw new Error("The document was not inserted");
  const lines = await tx
    .insert(salesDocumentLine)
    .values(
      copies.map((line, index) => ({
        ...line,
        ...(amounts[index] as (typeof amounts)[number]),
        tenantId,
        documentId: id,
        position: index + 1,
      })),
    )
    .returning();
  lines.sort((a, b) => a.position - b.position);

  const debt = await createReceivable(w, document, input.payment, agreed);
  const saved = { document, lines, affected: null, creditRows: [], lastVoid: null, ...debt, guides };
  assertSunatTakesIt(saved);
  await w.audit({
    action: "sales_document.created",
    entity: "sales_document",
    entityId: id,
    after: { ...document, ...(guides.length > 0 && { guides: guides.map(nameOf).join(", ") }) },
  });
  return { document: toResponse(saved), shortages, notice: rate?.notice ?? null };
}

export const nameOf = ({ series, number }: InvoicedGuide) => `${series}-${number}`;

/** What a document prints of the company and of the branch that issues it. */
export function issuerCopies(
  issuer: typeof company.$inferSelect,
  place: Pick<typeof schema.branch.$inferSelect, "address" | "ubigeo" | "establishmentCode">,
) {
  // Establishment 0000 is the fiscal address, and the copy its branch started with may be an old one.
  const { address, ubigeo } = place.establishmentCode === "0000" && issuer.address ? issuer : place;
  return {
    issuerName: issuer.legalName,
    issuerAddress: address,
    issuerUbigeo: ubigeo,
    establishmentCode: place.establishmentCode,
  };
}

/** Locks the customer, whose debt may change. `late`: also one that was deleted, or stopped being one, since the sale. */
export async function holdCustomer({ tx, tenantId }: Write, id: string, late = false) {
  const notFound = "Cliente no encontrado.";
  if (late) {
    const mine = and(eq(party.tenantId, tenantId), eq(party.id, id));
    const [row] = await tx.select().from(party).where(mine).for("no key update");
    return row ?? fail(404, notFound);
  }
  const row = await lockRow(tx, party, tenantId, id, notFound);
  if (!row.isCustomer) fail(409, `"${row.name}" no está registrado como cliente.`);
  return row;
}

/** The sales of a branch take their stock from here. Its branch is held, so it cannot change. */
export async function defaultWarehouse(
  { tx, tenantId }: Pick<Write, "tx" | "tenantId">,
  branchId: string,
): Promise<string> {
  const [row] = await tx
    .select({ id: warehouse.id })
    .from(warehouse)
    .where(
      and(
        eq(warehouse.tenantId, tenantId),
        eq(warehouse.branchId, branchId),
        eq(warehouse.isDefault, true),
        isNull(warehouse.deletedAt),
      ),
    );
  return row?.id ?? fail(409, "La sucursal no tiene un almacén principal.");
}

/** Once it has a number it must be possible to send it, so what SUNAT would refuse stops here. */
export function assertSunatTakesIt(saved: SavedDocument) {
  try {
    parseRequest(issueRequestSchema, toIssueRequest(saved));
  } catch (error) {
    if (!(error instanceof InvalidRequestError)) throw error;
    const [path = ""] = error.issues.map((issue) => issue.path);
    // Only the paths: the messages could carry the customer's data.
    console.error(`Document refused before issuing: ${error.issues.map((issue) => issue.path).join(", ")}`);
    if (path.startsWith("customer")) {
      fail(409, "SUNAT no aceptaría los datos de este cliente. Revisa su documento y su nombre.");
    }
    fail(409, "SUNAT no aceptaría este comprobante. Revisa sus líneas y los datos de tu empresa.");
  }
}

/**
 * What the sending needs, only from what was saved: never from the products, customers or company of
 * today. `readSalesDocument` gives the rows.
 */
export function toIssueRequest({
  document,
  lines,
  instalments,
  affected,
  guides,
}: Pick<SavedDocument, "document" | "lines" | "instalments" | "affected" | "guides">): IssueRequestInput {
  const { customerDocType, customerDocNumber, customerName } = document;
  // Lima is always UTC-5: see `toLimaDateString`.
  const issueTime = new Date(document.issuedAt.getTime() - 5 * 3_600_000).toISOString().slice(11, 19);
  const common = {
    issuer: {
      ruc: document.issuerRuc,
      legalName: document.issuerName,
      tradeName: null,
      address: document.issuerAddress,
      ubigeo: document.issuerUbigeo,
      establishmentCode: document.establishmentCode,
    },
    series: document.series,
    number: document.number,
    issueDate: document.issueDate,
    issueTime,
    customer:
      customerDocType && customerDocNumber && customerName
        ? {
            idType: customerDocType,
            idNumber: customerDocNumber,
            name: customerName,
            address: document.customerAddress,
          }
        : null,
    currency: document.currency,
    igvPercentage: document.igvPercentage,
    lines: lines.map((line) => ({
      code: line.code,
      // Nobody checks yet that it is in Catalog 25, and a wrong one uses up the number (R9). Saved, not sent.
      sunatCode: null,
      description: line.description,
      unit: line.unitSunatCode,
      quantity: line.quantity,
      igvTreatment: line.igvType,
      unitValue: line.unitValue,
      unitPrice: line.unitPrice,
      discount: "0.00",
      value: line.value,
      igv: line.igv,
    })),
    totals: {
      taxed: document.taxed,
      exempt: document.exempt,
      unaffected: document.unaffected,
      free: "0.00",
      igv: document.igv,
      total: document.total,
    },
    guides: guides.map(nameOf),
  };
  if (document.type === "boleta") return { type: "boleta", ...common };
  if (document.type !== "factura") {
    const { reasonCode, reason } = document;
    if (!affected || affected.id !== document.affectedId || !reasonCode || !reason) {
      throw new Error("A credit note came without what it credits");
    }
    return {
      type: "credit_note",
      ...common,
      affected: {
        type: document.type === "factura_credit_note" ? "factura" : "boleta",
        series: affected.series,
        number: affected.number,
      },
      // The request checks that it is one it knows.
      reasonCode: reasonCode as CreditNoteReason,
      reason,
    };
  }
  const payment =
    document.paymentCondition === "credit"
      ? { kind: "credit" as const, instalments: instalments.map(({ amount, dueDate }) => ({ amount, dueDate })) }
      : { kind: "cash" as const };
  return { type: "factura", ...common, payment, detraction: null };
}

/** Payments and credit notes go to the instalments in order. */
function nextDueDate(
  { paid, credited }: Pick<ReceivableRow, "paid" | "credited">,
  instalments: InstalmentRow[],
): string | null {
  const covered = sum([paid, credited]);
  let upTo = decimal("0");
  for (const { amount, dueDate } of instalments) {
    upTo = upTo.plus(decimal(amount));
    if (upTo.gt(covered)) return dueDate;
  }
  return null;
}

/** What the list and the document share. */
function toSummary(
  row: SalesDocumentRow,
  { receivable: debt, affected }: Pick<SavedDocument, "receivable" | "affected">,
  nextDueDate: string | null,
  hasFreeText: boolean,
): SalesDocumentSummary {
  const { id, branchId, type, series, number, status, issueDate, currency, exchangeRate, igvPercentage } = row;
  const { taxed, exempt, unaffected, igv, total } = row;
  const { customerId, customerDocType, customerDocNumber, customerName } = row;
  return {
    id,
    branchId,
    type,
    series,
    number,
    status,
    issuedAt: row.issuedAt.toISOString(),
    issueDate,
    soldAt: row.soldAt.toISOString(),
    issuedBy: row.issuedBy,
    customer:
      customerId && customerDocType && customerDocNumber && customerName
        ? {
            id: customerId,
            docType: customerDocType,
            docNumber: customerDocNumber,
            name: customerName,
            address: row.customerAddress,
          }
        : null,
    currency,
    exchangeRate,
    igvPercentage,
    taxed,
    exempt,
    unaffected,
    igv,
    total,
    // Who reviews the free text does it in the sale, not again in what credits it.
    needsReview: hasFreeText && !affected,
    credits:
      affected && row.reasonCode && row.reason
        ? {
            id: affected.id,
            series: affected.series,
            number: affected.number,
            reasonCode: row.reasonCode,
            reason: row.reason,
            returnsGoods: row.movesStock,
          }
        : null,
    payment: debt && {
      condition: row.paymentCondition,
      paid: debt.paid,
      credited: debt.credited,
      balance: balanceOf(debt),
      dueDate: debt.dueDate,
      nextDueDate,
    },
  };
}

export const toVoid = ({ status, reason, goodsLeft, createdAt }: typeof salesVoid.$inferSelect): SalesVoid => ({
  status,
  reason,
  goodsLeft,
  requestedAt: createdAt.toISOString(),
});

export function toResponse(saved: SavedDocument): SalesDocument {
  const { document, lastVoid, lines, instalments, payments, creditRows } = saved;
  const hasFreeText = lines.some((line) => line.productId === null);
  const summary = toSummary(
    document,
    saved,
    saved.receivable && nextDueDate(saved.receivable, instalments),
    hasFreeText,
  );
  // A voided collection keeps its payments and what undid them: neither is a payment any more.
  const undone = new Set(payments.map(({ reversesId }) => reversesId));
  return {
    ...summary,
    issuer: {
      ruc: document.issuerRuc,
      name: document.issuerName,
      address: document.issuerAddress,
      ubigeo: document.issuerUbigeo,
      establishmentCode: document.establishmentCode,
    },
    lines: lines.map(
      ({
        id: _i,
        tenantId: _t,
        documentId: _d,
        affectedLineId: _a,
        guideLineId: _g,
        createdAt: _c,
        updatedAt: _u,
        ...line
      }) => line,
    ),
    void: lastVoid && toVoid(lastVoid),
    guides: saved.guides,
    payment: summary.payment && {
      ...summary.payment,
      toReturn: toAmount(sum(creditRows.map((row) => row.toReturn))),
      instalments: instalments.map(({ amount, dueDate }) => ({ amount, dueDate })),
      payments: payments
        .filter(({ id, reversesId }) => !reversesId && !undone.has(id))
        .map(({ method, amount, reference, paidAt, collectionId }) => ({
          method,
          amount,
          reference,
          paidAt: paidAt.toISOString(),
          collectionId,
        })),
    },
  };
}

const affected = alias(salesDocument, "affected");
const withReceivable = and(
  eq(receivable.tenantId, salesDocument.tenantId),
  eq(receivable.documentId, salesDocument.id),
);
const withAffected = and(eq(affected.tenantId, salesDocument.tenantId), eq(affected.id, salesDocument.affectedId));

/** All the rows of a document, or 404. Queues pass `systemBranches()`. */
export async function readSalesDocument(
  db: Pick<Database, "select" | "selectDistinct">,
  tenantId: string,
  branches: BranchAccess,
  id: string,
): Promise<SavedDocument> {
  const [found] = await db
    .select({ document: salesDocument, receivable, affected })
    .from(salesDocument)
    .leftJoin(receivable, withReceivable)
    .leftJoin(affected, withAffected)
    .where(and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.id, id), branches.where(salesDocument.branchId)));
  if (!found) fail(404, "Comprobante no encontrado.");
  // One after the other: inside a transaction there is only one connection.
  const lines = await db
    .select()
    .from(salesDocumentLine)
    .where(and(eq(salesDocumentLine.tenantId, tenantId), eq(salesDocumentLine.documentId, id)))
    .orderBy(asc(salesDocumentLine.position));
  const [lastVoid = null] = await db
    .select()
    .from(salesVoid)
    .where(and(eq(salesVoid.tenantId, tenantId), eq(salesVoid.documentId, id)))
    .orderBy(desc(salesVoid.id))
    .limit(1);
  const guides = lines.some((line) => line.guideLineId) ? await guidesOf(db, tenantId, id) : [];
  if (!found.receivable) return { ...found, lastVoid, lines, instalments: [], payments: [], creditRows: [], guides };
  const receivableId = found.receivable.id;
  const instalments = await db
    .select()
    .from(receivableInstalment)
    .where(and(eq(receivableInstalment.tenantId, tenantId), eq(receivableInstalment.receivableId, receivableId)))
    .orderBy(asc(receivableInstalment.position));
  const payments = await db
    .select()
    .from(receivablePayment)
    .where(and(eq(receivablePayment.tenantId, tenantId), eq(receivablePayment.receivableId, receivableId)))
    .orderBy(asc(receivablePayment.id));
  const creditRows = await db
    .select()
    .from(receivableCredit)
    .where(
      and(
        eq(receivableCredit.tenantId, tenantId),
        eq(receivableCredit.receivableId, receivableId),
        not(isRegisterMoney(receivableCredit.tenantId, sql`${id}::uuid`)),
      ),
    );
  return { ...found, lastVoid, lines, instalments, payments, creditRows, guides };
}

export const getSalesDocument = async (db: Database, tenantId: string, branches: BranchAccess, id: string) =>
  toResponse(await inSnapshot(db, (tx) => readSalesDocument(tx, tenantId, branches, id)));

/** The newest first. */
export async function listSalesDocuments(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { page, pageSize, ...query }: SalesDocumentListQuery,
): Promise<SalesDocumentsResponse> {
  const [series, number] = query.number?.split("-") ?? [];
  const freeText = sql<boolean>`exists (select 1 from ${salesDocumentLine}
    where ${salesDocumentLine.tenantId} = ${salesDocument.tenantId}
      and ${salesDocumentLine.documentId} = ${salesDocument.id} and ${salesDocumentLine.productId} is null)`;
  const words = normalize(query.q ?? "")
    .split(" ")
    .filter(Boolean);
  // As it is now and as it was when it was issued. `strpos`, not `like`: nothing to escape.
  const customerText = sql`concat_ws(' ', ${party.searchText}, regexp_replace(lower(normalize(${salesDocument.customerName}, NFD)), '[\\u0300-\\u036f.''’]', '', 'g'), ${salesDocument.customerDocNumber})`;
  const [, qSeries, qNumber] = query.q?.toUpperCase().match(/^(?:([FB][0-9A-Z]{3})-?)?0*(\d{1,8})?$/) ?? [];
  const numbered = and(
    qSeries ? eq(salesDocument.series, qSeries) : undefined,
    qNumber ? eq(salesDocument.number, Number(qNumber)) : undefined,
  );
  // A few digits are a number: they would also be inside of many documents of customers.
  const onlyNumber = /^\d{1,4}$/.test(query.q ?? "");
  const found = query.q
    ? or(
        numbered,
        words.length > 0 && !onlyNumber
          ? and(...words.map((word) => sql`strpos(${customerText}, ${word}) > 0`))
          : sql`false`,
      )
    : undefined;
  const is = (value: "true" | "false" | undefined, condition: SQL) =>
    value && (value === "true" ? condition : sql`not (${condition})`);
  const where = and(
    eq(salesDocument.tenantId, tenantId),
    branches.where(salesDocument.branchId, query.branchId),
    query.type ? eq(salesDocument.type, query.type) : undefined,
    query.status ? eq(salesDocument.status, query.status) : undefined,
    query.customerId ? eq(salesDocument.customerId, query.customerId) : undefined,
    query.affectedId ? eq(salesDocument.affectedId, query.affectedId) : undefined,
    series ? eq(salesDocument.series, series) : undefined,
    number ? eq(salesDocument.number, Number(number)) : undefined,
    query.from ? gte(salesDocument.issueDate, query.from) : undefined,
    query.to ? lte(salesDocument.issueDate, query.to) : undefined,
    is(query.unpaid, isOwed),
    is(query.needsReview, sql`(${salesDocument.affectedId} is null and ${freeText})`),
    query.issuedBy ? eq(salesDocument.issuedBy, query.issuedBy) : undefined,
    found,
  );
  const ofCustomer = and(eq(party.tenantId, salesDocument.tenantId), eq(party.id, salesDocument.customerId));
  const valid = sql`filter (where ${notInArray(salesDocument.status, [...INVALID_STATUSES])})`;
  // The same as `nextDueDate`.
  const nextDue = sql<string | null>`(select min(due_date)::text from (
    select ${receivableInstalment.dueDate} as due_date,
      sum(${receivableInstalment.amount}) over (order by ${receivableInstalment.position}) as up_to
    from ${receivableInstalment}
    where ${receivableInstalment.tenantId} = ${receivable.tenantId} and ${receivableInstalment.receivableId} = ${receivable.id}
  ) as instalments where up_to > ${settled})`;
  const [sums, rows] = await Promise.all([
    db
      .select({
        currency: salesDocument.currency,
        all: sql<number>`count(*)::int`,
        documents: sql<number>`count(*) ${valid}::int`,
        total: sql<string>`coalesce(sum(case when ${salesDocument.affectedId} is null then ${salesDocument.total} else -${salesDocument.total} end) ${valid}, 0)::text`,
        balance: sql<string>`coalesce(sum(${receivable.amount} - ${settled}), 0)::text`,
      })
      .from(salesDocument)
      .leftJoin(receivable, withReceivable)
      .leftJoin(party, ofCustomer)
      .where(where)
      .groupBy(salesDocument.currency)
      .orderBy(salesDocument.currency),
    db
      .select({ document: salesDocument, receivable, affected, freeText, nextDueDate: nextDue })
      .from(salesDocument)
      .leftJoin(receivable, withReceivable)
      .leftJoin(party, ofCustomer)
      .leftJoin(affected, withAffected)
      .where(where)
      .orderBy(desc(salesDocument.issuedAt), desc(salesDocument.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return {
    page,
    pageSize,
    total: sums.reduce((total, { all }) => total + all, 0),
    totals: sums.map(({ currency, documents, total, balance }) => ({
      currency,
      documents,
      total: toAmount(decimal(total)),
      balance: toAmount(decimal(balance)),
    })),
    documents: rows.map((row) => toSummary(row.document, row, row.nextDueDate, row.freeText)),
  };
}
