import { type Database, schema } from "@ticketya/erp-db";
import { decimal, sum, toAmount } from "@ticketya/erp-db/decimal";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { type BranchAccess, lockBranchRow } from "../lib/branch-access";
import { fail } from "../lib/errors";
import type { Write } from "../lib/write";
import type { PurchasePayment, VoidRequest } from "../schemas/purchases";
import type {
  RecordSupplierPaymentRequest,
  SupplierPayment,
  SupplierPaymentListQuery,
  SupplierPaymentResponse,
  SupplierPaymentSummary,
  SupplierPaymentsResponse,
} from "../schemas/supplier-payments";
import { lockPayable, lockPayables, movePayables, type PayableRow, reversePayables } from "./payables";
import { SYMBOLS } from "./receivables";

const { party, payable, payableMovement, purchase, supplierPayment } = schema;
type Reader = Pick<Database, "select">;
type Way = Pick<typeof supplierPayment.$inferInsert, "method" | "reference" | "paidDate">;

const NOT_FOUND = "No encontramos este pago.";
const PURCHASE_NOT_FOUND = "Compra no encontrada.";

const nameOf = ({ series, number }: { series: string | null; number: string | null }) =>
  [series, number].filter(Boolean).join("-");

/** For the audit log, which people read and search: what it paid. */
const purchasesIn = ({ purchases }: SupplierPayment) =>
  purchases.map((one) => `${nameOf(one)}: ${one.amount}`).join(", ");

/** Saves money paid for debts that are locked, all of one supplier, branch and currency. */
async function savePayment(w: Write, way: Way, paying: { debt: PayableRow; amount: string }[]) {
  const { tx, tenantId, userId, branches, audit } = w;
  const { branchId, supplierId, currency } = (paying[0] as (typeof paying)[number]).debt;
  const total = toAmount(sum(paying.map(({ amount }) => amount)));
  const [row] = await tx
    .insert(supplierPayment)
    .values({ ...way, tenantId, branchId, supplierId, currency, total, createdBy: userId })
    .returning();
  if (!row) throw new Error("The payment was not inserted");
  await movePayables(
    w,
    paying.map(({ debt, amount }) => ({
      before: debt,
      reason: "supplier_payment",
      sourceId: row.id,
      amount: decimal(amount).times("-1"),
    })),
  );
  const saved = await getSupplierPayment(tx, tenantId, branches, row.id);
  const after = { ...row, purchases: purchasesIn(saved) };
  await audit({ action: "supplier_payment.registered", entity: "supplier_payment", entityId: row.id, after });
  return saved;
}

/** Money for a supplier, spread over the purchases it pays. Never more than what is owed for each one. */
export async function recordSupplierPayment(
  w: Write,
  { supplierId, method, reference, paidDate, purchases }: RecordSupplierPaymentRequest,
): Promise<SupplierPaymentResponse> {
  const { tx, tenantId, branches } = w;
  const today = toLimaDateString(new Date());
  if (paidDate && paidDate > today) fail(400, "La fecha del pago no puede ser futura.");

  const ids = purchases.map(({ purchaseId }) => purchaseId);
  const debts = new Map((await lockPayables(w, ids)).map((debt) => [debt.purchaseId, debt]));
  // After locking the debts: a purchase that was being voided is already void.
  const found = await tx
    .select({ id: purchase.id, status: purchase.status, series: purchase.series, number: purchase.number })
    .from(purchase)
    .where(and(eq(purchase.tenantId, tenantId), inArray(purchase.id, ids)));
  const documents = new Map(found.map((one) => [one.id, one]));
  const paying = purchases.map(({ purchaseId, amount }) => {
    const debt = debts.get(purchaseId);
    const document = documents.get(purchaseId);
    // A draft owes nothing yet.
    if (!debt || !document) fail(404, PURCHASE_NOT_FOUND);
    // First of all: nothing is said about a purchase of a branch they cannot read.
    branches.assertCanWrite(debt.branchId, PURCHASE_NOT_FOUND);
    return { debt, amount: toAmount(amount), name: nameOf(document), isVoid: document.status === "void" };
  });
  const { branchId, currency } = (paying[0] as (typeof paying)[number]).debt;
  for (const { debt, name, isVoid, amount } of paying) {
    if (debt.supplierId !== supplierId) fail(409, `La compra ${name} es de otro proveedor.`);
    if (isVoid) fail(409, `La compra ${name} está anulada.`);
    if (debt.branchId !== branchId)
      fail(409, "Las compras son de sucursales distintas: registra un pago por cada una.");
    if (debt.currency !== currency) fail(409, "Hay compras en soles y en dólares: registra un pago por cada moneda.");
    // Below zero, the supplier is the one who owes.
    if (!decimal(debt.balance).gt("0")) fail(409, `La compra ${name} ya no tiene deuda.`);
    if (decimal(amount).gt(decimal(debt.balance))) {
      const show = (value: string) => `${SYMBOLS[currency]} ${value}`;
      fail(409, `De la compra ${name} debes ${show(debt.balance)}: no puedes pagar ${show(amount)}.`);
    }
  }
  return { payment: await savePayment(w, { method, reference, paidDate: paidDate ?? today }, paying) };
}

/** A purchase that was paid in cash when it was made: all of it, on its date. */
export async function payPurchase(
  w: Write,
  purchaseId: string,
  { method, reference, paidDate }: PurchasePayment & { paidDate: string },
): Promise<void> {
  const debt = await lockPayable(w, purchaseId);
  // Everything was for free.
  if (decimal(debt.balance).eq("0")) return;
  await savePayment(w, { method, reference, paidDate }, [{ debt, amount: debt.balance }]);
}

/** Its purchases are owed again, with opposite movements. Nothing is erased. */
export async function voidSupplierPayment(
  w: Write,
  id: string,
  { reason }: VoidRequest,
): Promise<SupplierPaymentResponse> {
  const { tx, tenantId, userId, branches, audit } = w;
  const before = await lockBranchRow(w, supplierPayment, id, NOT_FOUND);
  if (before.voidedAt) fail(409, "Este pago ya está anulado.");
  await reversePayables(w, { reason: "supplier_payment", sourceId: id });
  const [after] = await tx
    .update(supplierPayment)
    .set({ voidedAt: new Date(), voidedBy: userId, voidReason: reason })
    .where(and(eq(supplierPayment.tenantId, tenantId), eq(supplierPayment.id, id)))
    .returning();
  const saved = await getSupplierPayment(tx, tenantId, branches, id);
  await audit({
    action: "supplier_payment.voided",
    entity: "supplier_payment",
    entityId: id,
    before,
    // They did not change, but without them nobody could tell which one was voided.
    after: { ...after, purchases: purchasesIn(saved) },
  });
  return { payment: saved };
}

const ofSupplier = and(eq(party.tenantId, supplierPayment.tenantId), eq(party.id, supplierPayment.supplierId));
const SUMMARY = { row: supplierPayment, supplier: { id: party.id, name: party.name, docNumber: party.docNumber } };

function toSummary({
  row,
  supplier,
}: {
  row: typeof supplierPayment.$inferSelect;
  supplier: SupplierPaymentSummary["supplier"];
}): SupplierPaymentSummary {
  const { id, branchId, currency, method, reference, paidDate, total, createdAt, voidedAt, voidReason } = row;
  return {
    ...{ id, branchId, supplier, currency, method, reference, paidDate, total, voidReason },
    createdAt: createdAt.toISOString(),
    voidedAt: voidedAt?.toISOString() ?? null,
  };
}

/** What each payment took off each debt, without what undid it. */
const isPayment = and(eq(payableMovement.reason, "supplier_payment"), isNull(payableMovement.reversesId));
const ofMovement = and(eq(payable.tenantId, payableMovement.tenantId), eq(payable.id, payableMovement.payableId));
const paid = (amount: string) => toAmount(decimal(amount).times("-1"));

export async function getSupplierPayment(
  db: Reader,
  tenantId: string,
  branches: BranchAccess,
  id: string,
): Promise<SupplierPayment> {
  const [found] = await db
    .select(SUMMARY)
    .from(supplierPayment)
    .innerJoin(party, ofSupplier)
    .where(
      and(eq(supplierPayment.tenantId, tenantId), eq(supplierPayment.id, id), branches.where(supplierPayment.branchId)),
    );
  if (!found) fail(404, NOT_FOUND);
  const purchases = await db
    .select({
      id: purchase.id,
      documentType: purchase.documentType,
      series: purchase.series,
      number: purchase.number,
      amount: payableMovement.amount,
      balance: payable.balance,
    })
    .from(payableMovement)
    .innerJoin(payable, ofMovement)
    .innerJoin(purchase, and(eq(purchase.tenantId, payable.tenantId), eq(purchase.id, payable.purchaseId)))
    .where(and(eq(payableMovement.tenantId, tenantId), isPayment, eq(payableMovement.sourceId, id)))
    .orderBy(asc(purchase.issueDate), asc(purchase.id));
  return { ...toSummary(found), purchases: purchases.map((one) => ({ ...one, amount: paid(one.amount) })) };
}

/** What was paid for one purchase, oldest first, the void ones too. Check its branch before. */
export async function paymentsOf(db: Reader, tenantId: string, purchaseId: string) {
  const rows = await db
    .select({ row: supplierPayment, amount: payableMovement.amount })
    .from(payableMovement)
    .innerJoin(payable, ofMovement)
    .innerJoin(
      supplierPayment,
      and(eq(supplierPayment.tenantId, payableMovement.tenantId), eq(supplierPayment.id, payableMovement.sourceId)),
    )
    .where(
      and(
        eq(payableMovement.tenantId, tenantId),
        isPayment,
        eq(payable.purchaseId, purchaseId),
        isNull(payable.deletedAt),
      ),
    )
    .orderBy(asc(supplierPayment.paidDate), asc(supplierPayment.id));
  return rows.map(({ row: { id, method, reference, paidDate, voidedAt, voidReason }, amount }) => ({
    ...{ id, method, reference, paidDate, voidReason },
    amount: paid(amount),
    voidedAt: voidedAt?.toISOString() ?? null,
  }));
}

/** The last ones paid first. */
export async function listSupplierPayments(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { branchId, supplierId, method, status, from, to, page, pageSize }: SupplierPaymentListQuery,
): Promise<SupplierPaymentsResponse> {
  const where = and(
    eq(supplierPayment.tenantId, tenantId),
    branches.where(supplierPayment.branchId, branchId),
    supplierId ? eq(supplierPayment.supplierId, supplierId) : undefined,
    method ? eq(supplierPayment.method, method) : undefined,
    status === "active" ? isNull(supplierPayment.voidedAt) : undefined,
    status === "voided" ? isNotNull(supplierPayment.voidedAt) : undefined,
    from ? gte(supplierPayment.paidDate, from) : undefined,
    to ? lte(supplierPayment.paidDate, to) : undefined,
  );
  const [[counted], rows] = await Promise.all([
    db.select({ total: count() }).from(supplierPayment).where(where),
    db
      .select(SUMMARY)
      .from(supplierPayment)
      .innerJoin(party, ofSupplier)
      .where(where)
      .orderBy(desc(supplierPayment.paidDate), desc(supplierPayment.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { page, pageSize, total: counted?.total ?? 0, payments: rows.map(toSummary) };
}
