import { type Database, schema } from "@ticketya/erp-db";
import { type DecimalInput, decimal, sum, toAmount } from "@ticketya/erp-db/decimal";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, count, eq, gt, inArray, isNull, lt, lte, ne, sql, sum as total } from "drizzle-orm";
import type { BranchAccess } from "../lib/branch-access";
import { conflicts, fail } from "../lib/errors";
import type { Write } from "../lib/write";
import type { PayableListQuery, PayablesResponse } from "../schemas/payables";

const { party, payable, payableMovement, purchase } = schema;
export type PayableRow = typeof payable.$inferSelect;
type Movement = Pick<typeof payableMovement.$inferInsert, "reason" | "sourceId" | "reversesId"> & {
  before: PayableRow;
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

/** The debts of some purchases, locked in id order. A draft has none. Whoever asks checks their branches. */
export function lockPayables({ tx, tenantId }: Write, purchaseIds: string[]): Promise<PayableRow[]> {
  return tx
    .select()
    .from(payable)
    .where(and(eq(payable.tenantId, tenantId), inArray(payable.purchaseId, purchaseIds), isNull(payable.deletedAt)))
    .orderBy(asc(payable.id))
    .for("no key update");
}

/** Locks the debt of a purchase. Lock the purchase first. */
export async function lockPayable(w: Write, purchaseId: string): Promise<PayableRow> {
  const [found] = await lockPayables(w, [purchaseId]);
  if (!found) throw new Error("A registered purchase has no payable");
  w.branches.assertCanWrite(found.branchId);
  return found;
}

/** The only way to change debts: with their movements. Each `before` must be locked, and appear once. */
export async function movePayables({ tx, tenantId, userId }: Write, movements: Movement[]): Promise<void> {
  await tx
    .insert(payableMovement)
    .values(
      movements.map(({ before, amount, ...movement }) => ({
        ...movement,
        tenantId,
        payableId: before.id,
        amount: toAmount(amount),
        balance: toAmount(decimal(before.balance).plus(decimal(amount))),
        userId,
      })),
    )
    .catch(onConflict);
  await tx
    .update(payable)
    .set({
      balance: sql`(select sum(${payableMovement.amount}) from ${payableMovement}
        where ${payableMovement.tenantId} = ${payable.tenantId} and ${payableMovement.payableId} = ${payable.id})`,
    })
    .where(
      and(
        eq(payable.tenantId, tenantId),
        inArray(
          payable.id,
          movements.map(({ before }) => before.id),
        ),
      ),
    );
}

/**
 * A supplier gave money back because it owed it. Undoing the payment or the credit note behind that would leave a
 * refund of nothing: the refund is voided first.
 */
async function assertRefundsStand(
  { tx, tenantId }: Write,
  debts: PayableRow[],
  originals: ReadonlyMap<string, Pick<typeof payableMovement.$inferSelect, "amount">>,
): Promise<void> {
  const owedAgain = debts.filter(({ id, balance }) =>
    decimal(balance)
      .minus(decimal(originals.get(id)?.amount ?? "0"))
      .gt("0"),
  );
  if (owedAgain.length === 0) return;
  const [refunded] = await tx
    .select({ series: purchase.series, number: purchase.number })
    .from(payableMovement)
    .innerJoin(payable, and(eq(payable.tenantId, payableMovement.tenantId), eq(payable.id, payableMovement.payableId)))
    .innerJoin(purchase, and(eq(purchase.tenantId, payable.tenantId), eq(purchase.id, payable.purchaseId)))
    .where(
      and(
        eq(payableMovement.tenantId, tenantId),
        eq(payableMovement.reason, "supplier_refund"),
        inArray(
          payableMovement.payableId,
          owedAgain.map(({ id }) => id),
        ),
      ),
    )
    .groupBy(purchase.id, purchase.series, purchase.number)
    // The void ones add up to zero.
    .having(gt(total(payableMovement.amount), "0"))
    .limit(1);
  if (refunded) {
    const name = [refunded.series, refunded.number].filter(Boolean).join("-");
    fail(409, `El proveedor ya devolvió dinero por la compra ${name}. El dueño debe anular ese reembolso primero.`);
  }
}

/** Undoes what a document did to every debt it changed, when it is voided. Both movements stay. */
export async function reversePayables(
  w: Write,
  source: Pick<typeof payableMovement.$inferSelect, "reason" | "sourceId">,
): Promise<void> {
  const rows = await w.tx
    .select({ movement: payableMovement, purchaseId: payable.purchaseId })
    .from(payableMovement)
    .innerJoin(payable, and(eq(payable.tenantId, payableMovement.tenantId), eq(payable.id, payableMovement.payableId)))
    .where(
      and(
        eq(payableMovement.tenantId, w.tenantId),
        eq(payableMovement.reason, source.reason),
        eq(payableMovement.sourceId, source.sourceId),
        isNull(payableMovement.reversesId),
      ),
    );
  if (rows.length === 0) throw new Error("The document did not change any debt");
  const originals = new Map(rows.map(({ movement }) => [movement.payableId, movement]));
  const debts = await lockPayables(
    w,
    rows.map(({ purchaseId }) => purchaseId),
  );
  await assertRefundsStand(w, debts, originals);
  await movePayables(
    w,
    debts.map((before) => {
      const original = originals.get(before.id);
      if (!original) throw new Error("A debt has no movement to undo");
      w.branches.assertCanWrite(before.branchId);
      return { ...source, before, amount: decimal(original.amount).times("-1"), reversesId: original.id };
    }),
  );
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
  await movePayables(w, [{ before, reason: "supplier_credit_note", sourceId: noteId, amount: amount.times("-1") }]);
}

/** When that credit note is voided. */
export const uncreditPayable = (w: Write, noteId: string): Promise<void> =>
  reversePayables(w, { reason: "supplier_credit_note", sourceId: noteId });

/** When a purchase is voided. What else changed its debt must be voided first. */
export async function closePayable(w: Write, purchaseId: string): Promise<void> {
  const before = await lockPayable(w, purchaseId);
  if (!decimal(before.balance).eq(decimal(before.amount))) {
    fail(409, "La deuda de esta compra ya cambió por otros documentos. Anúlalos primero.");
  }
  await reversePayables(w, { reason: "purchase", sourceId: purchaseId });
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
