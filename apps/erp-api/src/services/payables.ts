import { schema } from "@ticketya/erp-db";
import { type DecimalInput, decimal, toAmount } from "@ticketya/erp-db/decimal";
import { and, eq, isNull } from "drizzle-orm";
import { lockBranchRow } from "../lib/branch-access";
import { conflicts, fail } from "../lib/errors";
import type { Write } from "../lib/write";

const { payable, payableMovement } = schema;
type PayableRow = typeof payable.$inferSelect;
type Movement = Pick<typeof payableMovement.$inferInsert, "reason" | "sourceId" | "reversesId"> & {
  amount: DecimalInput;
};

const onConflict = conflicts({
  payable_movement_source_idx: "Este documento ya cambió la deuda.",
  payable_movement_reverses_idx: "Este documento ya se anuló.",
});

/** The debt of a registered purchase. */
export async function openPayable(
  { tx, tenantId, userId }: Write,
  values: Pick<PayableRow, "branchId" | "supplierId" | "purchaseId" | "currency" | "dueDate" | "amount">,
): Promise<void> {
  const [row] = await tx
    .insert(payable)
    .values({ ...values, tenantId, balance: values.amount })
    .returning();
  if (!row) throw new Error("The payable was not inserted");
  await tx.insert(payableMovement).values({
    tenantId,
    payableId: row.id,
    reason: "purchase",
    sourceId: row.purchaseId,
    amount: row.amount,
    balance: row.balance,
    userId,
  });
}

/** Locks the debt of a purchase. Lock the purchase first. */
export async function lockPayable(w: Write, purchaseId: string): Promise<PayableRow> {
  const [found] = await w.tx
    .select({ id: payable.id })
    .from(payable)
    .where(and(eq(payable.tenantId, w.tenantId), eq(payable.purchaseId, purchaseId), isNull(payable.deletedAt)));
  if (!found) throw new Error("A registered purchase has no payable");
  return lockBranchRow(w, payable, found.id);
}

/** The only way to change a debt: with its movement. `before` must come from `lockPayable`. */
async function movePayable({ tx, tenantId, userId }: Write, before: PayableRow, movement: Movement) {
  const balance = toAmount(decimal(before.balance).plus(decimal(movement.amount)));
  await tx
    .insert(payableMovement)
    .values({ ...movement, amount: toAmount(movement.amount), tenantId, payableId: before.id, balance, userId })
    .catch(onConflict);
  await tx
    .update(payable)
    .set({ balance })
    .where(and(eq(payable.tenantId, tenantId), eq(payable.id, before.id)));
}

/** Undoes what a document did to the debt, when it is voided. Both movements stay. */
async function reversePayable(
  w: Write,
  before: PayableRow,
  source: Pick<typeof payableMovement.$inferSelect, "reason" | "sourceId">,
) {
  const [original] = await w.tx
    .select()
    .from(payableMovement)
    .where(
      and(
        eq(payableMovement.tenantId, w.tenantId),
        eq(payableMovement.reason, source.reason),
        eq(payableMovement.sourceId, source.sourceId),
        isNull(payableMovement.reversesId),
      ),
    );
  if (!original) throw new Error("The document did not change the debt");
  await movePayable(w, before, {
    ...source,
    amount: decimal(original.amount).times("-1"),
    reversesId: original.id,
  });
}

/** When a purchase is voided. What else changed its debt must be voided first. */
export async function closePayable(w: Write, purchaseId: string): Promise<void> {
  const before = await lockPayable(w, purchaseId);
  if (!decimal(before.balance).eq(decimal(before.amount))) {
    fail(409, "La deuda de esta compra ya cambió por otros documentos. Anúlalos primero.");
  }
  await reversePayable(w, before, { reason: "purchase", sourceId: purchaseId });
}
