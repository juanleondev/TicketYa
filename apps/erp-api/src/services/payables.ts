import { type Database, schema } from "@ticketya/erp-db";
import { type DecimalInput, decimal, sum, toAmount } from "@ticketya/erp-db/decimal";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, count, eq, gt, isNull, lt, lte, ne, sql, sum as total } from "drizzle-orm";
import { type BranchAccess, lockBranchRow } from "../lib/branch-access";
import { conflicts, fail } from "../lib/errors";
import type { Write } from "../lib/write";
import type { PayableListQuery, PayablesResponse } from "../schemas/payables";

const { party, payable, payableMovement, purchase } = schema;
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

/**
 * What a credit note takes off the debt of its purchase: its total, but all the credits together never more than
 * the purchase. The last one, when nothing that was paid for is left to return, clears the cents of the rounding
 * too. Lock the purchase first.
 */
export async function creditPayable(
  w: Write,
  purchaseId: string,
  { noteId, total, isLast }: { noteId: string; total: string; isLast: boolean },
): Promise<void> {
  const before = await lockPayable(w, purchaseId);
  const credits = await w.tx
    .select({ amount: payableMovement.amount })
    .from(payableMovement)
    .where(
      and(
        eq(payableMovement.tenantId, w.tenantId),
        eq(payableMovement.payableId, before.id),
        eq(payableMovement.reason, "supplier_credit_note"),
      ),
    );
  // The voided ones add up to zero.
  const rest = decimal(before.amount).plus(sum(credits.map((credit) => credit.amount)));
  const amount = isLast || rest.lt(decimal(total)) ? rest : decimal(total);
  await movePayable(w, before, {
    reason: "supplier_credit_note",
    sourceId: noteId,
    amount: amount.times("-1"),
  });
}

/** When that credit note is voided. */
export async function uncreditPayable(w: Write, purchaseId: string, noteId: string): Promise<void> {
  await reversePayable(w, await lockPayable(w, purchaseId), { reason: "supplier_credit_note", sourceId: noteId });
}

/** When a purchase is voided. What else changed its debt must be voided first. */
export async function closePayable(w: Write, purchaseId: string): Promise<void> {
  const before = await lockPayable(w, purchaseId);
  if (!decimal(before.balance).eq(decimal(before.amount))) {
    fail(409, "La deuda de esta compra ya cambió por otros documentos. Anúlalos primero.");
  }
  await reversePayable(w, before, { reason: "purchase", sourceId: purchaseId });
}

/** What is owed for the purchases that are not void, the first to pay first. */
export async function listPayables(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { branchId, supplierId, currency, status, dueTo, page, pageSize }: PayableListQuery,
): Promise<PayablesResponse> {
  const ofPurchase = and(eq(purchase.tenantId, payable.tenantId), eq(purchase.id, payable.purchaseId));
  const ofSupplier = and(eq(party.tenantId, payable.tenantId), eq(party.id, payable.supplierId));
  const today = toLimaDateString(new Date());
  // Below zero, the supplier is the one who owes.
  const overdueNow = and(gt(payable.balance, "0"), lt(payable.dueDate, today));
  const ofStatus = {
    open: ne(payable.balance, "0"),
    overdue: overdueNow,
    settled: eq(payable.balance, "0"),
    all: undefined,
  };
  const where = and(
    eq(payable.tenantId, tenantId),
    isNull(payable.deletedAt),
    branches.where(payable.branchId, branchId),
    eq(purchase.status, "registered"),
    supplierId ? eq(payable.supplierId, supplierId) : undefined,
    currency ? eq(payable.currency, currency) : undefined,
    ofStatus[status],
    dueTo ? lte(payable.dueDate, dueTo) : undefined,
  );
  const [totals, rows] = await Promise.all([
    db
      .select({
        currency: payable.currency,
        rows: count(),
        balance: total(payable.balance),
        overdue: sql<string | null>`${total(payable.balance)} filter (where ${overdueNow})`,
      })
      .from(payable)
      .innerJoin(purchase, ofPurchase)
      .where(where)
      .groupBy(payable.currency)
      .orderBy(payable.currency),
    db
      .select({
        id: payable.id,
        branchId: payable.branchId,
        currency: payable.currency,
        dueDate: payable.dueDate,
        amount: payable.amount,
        balance: payable.balance,
        supplier: { id: party.id, name: party.name, docNumber: party.docNumber },
        purchase: {
          id: purchase.id,
          documentType: purchase.documentType,
          series: purchase.series,
          number: purchase.number,
          issueDate: purchase.issueDate,
        },
      })
      .from(payable)
      .innerJoin(purchase, ofPurchase)
      .innerJoin(party, ofSupplier)
      .where(where)
      .orderBy(asc(payable.dueDate), asc(payable.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return {
    page,
    pageSize,
    total: totals.reduce((all, { rows }) => all + rows, 0),
    payables: rows,
    totals: totals.map(({ currency, balance, overdue }) => ({
      currency,
      balance: toAmount(balance ?? "0"),
      overdue: toAmount(overdue ?? "0"),
    })),
    today,
  };
}
