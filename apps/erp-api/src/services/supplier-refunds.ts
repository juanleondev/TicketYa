import { type Database, schema } from "@ticketya/erp-db";
import { decimal, toAmount } from "@ticketya/erp-db/decimal";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, eq } from "drizzle-orm";
import { lockBranchRow } from "../lib/branch-access";
import { fail } from "../lib/errors";
import type { Write } from "../lib/write";
import type { SupplierRefund, SupplierRefundRequest, VoidRequest } from "../schemas/purchases";
import { lockPayable, movePayables, reversePayables } from "./payables";
import { SYMBOLS } from "./receivables";

const { purchase, supplierRefund } = schema;
const PURCHASE_NOT_FOUND = "Compra no encontrada.";

/** Money that came back for a purchase, never more than what its supplier owes. */
export async function recordSupplierRefund(
  w: Write,
  purchaseId: string,
  { amount, method, reference, refundedDate }: SupplierRefundRequest,
): Promise<void> {
  const { tx, tenantId, userId, audit } = w;
  const today = toLimaDateString(new Date());
  if (refundedDate && refundedDate > today) fail(400, "La fecha del reembolso no puede ser futura.");
  const bought = await lockBranchRow(w, purchase, purchaseId, PURCHASE_NOT_FOUND);
  if (bought.status === "draft") fail(409, "Es un borrador: todavía no hay nada que reembolsar.");
  if (bought.status === "void") fail(409, "Esta compra está anulada.");
  const day = refundedDate ?? today;
  if (bought.issueDate && day < bought.issueDate) fail(409, "El reembolso no puede ser anterior a la compra.");
  const debt = await lockPayable(w, purchaseId);
  const owes = decimal(debt.balance).times("-1");
  if (!owes.gt("0")) fail(409, "El proveedor no te debe nada por esta compra.");
  if (decimal(amount).gt(owes)) {
    const show = (value: string) => `${SYMBOLS[bought.currency]} ${value}`;
    fail(409, `El proveedor te debe ${show(toAmount(owes))}: no puedes registrar ${show(toAmount(amount))}.`);
  }
  const [row] = await tx
    .insert(supplierRefund)
    .values({
      ...{ tenantId, branchId: bought.branchId, purchaseId, amount: toAmount(amount), method, reference },
      ...{ refundedDate: day, createdBy: userId },
    })
    .returning();
  if (!row) throw new Error("The refund was not inserted");
  await movePayables(w, [{ before: debt, reason: "supplier_refund", sourceId: row.id, amount }]);
  await audit({
    action: "supplier_refund.registered",
    entity: "supplier_refund",
    entityId: row.id,
    after: { ...row, currency: bought.currency, supplierId: bought.supplierId, purchase: nameOf(bought) },
  });
}

const nameOf = ({ series, number }: typeof purchase.$inferSelect) => [series, number].filter(Boolean).join("-");

/** The supplier owes it again. Nothing is erased. */
export async function voidSupplierRefund(
  w: Write,
  purchaseId: string,
  id: string,
  { reason }: VoidRequest,
): Promise<void> {
  const { tx, tenantId, userId, audit } = w;
  const bought = await lockBranchRow(w, purchase, purchaseId, PURCHASE_NOT_FOUND);
  const isIt = and(
    eq(supplierRefund.tenantId, tenantId),
    eq(supplierRefund.id, id),
    eq(supplierRefund.purchaseId, purchaseId),
  );
  const [before] = await tx.select().from(supplierRefund).where(isIt);
  if (!before) fail(404, "No encontramos este reembolso.");
  if (before.voidedAt) fail(409, "Este reembolso ya está anulado.");
  await reversePayables(w, { reason: "supplier_refund", sourceId: id });
  const [after] = await tx
    .update(supplierRefund)
    .set({ voidedAt: new Date(), voidedBy: userId, voidReason: reason })
    .where(isIt)
    .returning();
  await audit({
    action: "supplier_refund.voided",
    entity: "supplier_refund",
    entityId: id,
    before,
    // They did not change, but without them nobody could tell which one was voided.
    after: { ...after, supplierId: bought.supplierId, purchase: `${nameOf(bought)}: ${before.amount}` },
  });
}

/** Of one purchase, oldest first, the void ones too. Check its branch before. */
export async function supplierRefundsOf(
  db: Pick<Database, "select">,
  tenantId: string,
  purchaseId: string,
): Promise<SupplierRefund[]> {
  const rows = await db
    .select()
    .from(supplierRefund)
    .where(and(eq(supplierRefund.tenantId, tenantId), eq(supplierRefund.purchaseId, purchaseId)))
    .orderBy(asc(supplierRefund.refundedDate), asc(supplierRefund.id));
  return rows.map(({ id, amount, method, reference, refundedDate, createdAt, voidedAt, voidReason }) => ({
    ...{ id, amount, method, reference, refundedDate, voidReason },
    createdAt: createdAt.toISOString(),
    voidedAt: voidedAt?.toISOString() ?? null,
  }));
}
