import { schema } from "@ticketya/erp-db";
import { type Decimal, decimal, sum, toAmount } from "@ticketya/erp-db/decimal";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { fail } from "../lib/errors";
import type { Write } from "../lib/write";
import type { PaymentRequest } from "../schemas/sales-documents";

const { receivable, receivableInstalment, receivablePayment } = schema;
type Party = typeof schema.party.$inferSelect;
type Document = typeof schema.salesDocument.$inferSelect;
export type ReceivableRow = typeof receivable.$inferSelect;
export type InstalmentRow = typeof receivableInstalment.$inferSelect;
export type PaymentRow = typeof receivablePayment.$inferSelect;
type Instalment = Pick<InstalmentRow, "amount" | "dueDate">;

export const SYMBOLS = { PEN: "S/", USD: "US$" };
const addDays = (day: string, days: number) => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);

/** What is still owed. */
export const balanceOf = ({ amount, paid }: Pick<ReceivableRow, "amount" | "paid">) =>
  toAmount(decimal(amount).minus(decimal(paid)));
/** For a query: the part of its amount that does not have to be paid any more. */
export const settled = sql`${receivable.paid}`;
/** Condition for the ones that still owe something. */
export const isOwed = lt(receivable.paid, receivable.amount);

const inSoles = (amount: Decimal, exchangeRate: string | null) => amount.times(decimal(exchangeRate ?? "1"));

/** What a customer owes in all the branches, in soles: each debt at the rate of its document. */
async function debtOf({ tx, tenantId }: Write, customerId: string): Promise<Decimal> {
  const rows = await tx
    .select({ amount: receivable.amount, paid: receivable.paid, exchangeRate: receivable.exchangeRate })
    .from(receivable)
    .where(and(eq(receivable.tenantId, tenantId), eq(receivable.customerId, customerId), isOwed));
  return sum(rows.map((row) => inSoles(decimal(row.amount).minus(decimal(row.paid)), row.exchangeRate)));
}

/**
 * When a credit sale is paid. The customer must be locked, so that two sales at once cannot both fit in
 * what is left of the limit. `late` sales were already made: neither the terms nor the limit refuse them,
 * and what was due before the document is due the day after it, the first that SUNAT accepts.
 */
export async function agreeCredit(
  w: Write,
  customer: Party | null,
  sale: Pick<Document, "issueDate" | "total"> & { exchangeRate: string | null },
  { days, instalments }: Extract<PaymentRequest, { condition: "credit" }>,
  late: boolean,
): Promise<Instalment[]> {
  if (!customer) fail(409, "Una venta al crédito necesita un cliente.");
  const { name, paymentTermDays, creditLimit } = customer;
  if (!late && (paymentTermDays === 0 || decimal(creditLimit).eq("0"))) {
    fail(409, `"${name}" no tiene crédito. El dueño o el contador puede dárselo.`);
  }
  const asked = instalments ?? [{ amount: sale.total, dueDate: addDays(sale.issueDate, days ?? paymentTermDays) }];
  const first = addDays(sale.issueDate, 1);
  const agreed = asked.map(({ amount, dueDate }) => ({
    amount: toAmount(amount),
    dueDate: late && dueDate < first ? first : dueDate,
  }));
  const last = agreed.at(-1) as Instalment;
  if ((agreed[0] as Instalment).dueDate < first) {
    fail(400, "Las cuotas deben vencer después de la fecha de emisión.");
  }
  if (!late && last.dueDate > addDays(sale.issueDate, paymentTermDays)) {
    fail(409, `"${name}" tiene ${paymentTermDays} días para pagar, y esta venta vence después.`);
  }
  if (!sum(agreed.map(({ amount }) => amount)).eq(sale.total)) {
    fail(400, `Las cuotas deben sumar el total del comprobante: ${sale.total}.`);
  }
  if (!late) {
    const debt = toAmount((await debtOf(w, customer.id)).plus(inSoles(decimal(sale.total), sale.exchangeRate)));
    if (decimal(debt).gt(creditLimit)) {
      fail(409, `Con esta venta "${name}" debería S/ ${debt} y su límite de crédito es S/ ${creditLimit}.`);
    }
  }
  return agreed;
}

/** How a cash sale was paid: the payments add up to the total. The only one may leave its amount out. */
function settle(
  { total, currency }: Pick<Document, "total" | "currency">,
  payments: Extract<PaymentRequest, { condition: "cash" }>["payments"],
) {
  const settled = payments.map(({ method, reference = null, amount = total }) => ({
    method,
    reference,
    amount: toAmount(amount),
  }));
  const paid = sum(settled.map(({ amount }) => amount));
  if (!paid.eq(total)) {
    const show = (value: string) => `${SYMBOLS[currency]} ${value}`;
    fail(400, `Los pagos suman ${show(toAmount(paid))} y el total es ${show(total)}.`);
  }
  return settled;
}

/** What the document has to be paid: a cash sale is settled at once, a credit one owes its instalments. */
export async function createReceivable(
  { tx, tenantId, userId, branches, audit }: Write,
  document: Document,
  payment: PaymentRequest,
  agreed: Instalment[],
) {
  branches.assertCanWrite(document.branchId);
  const settled = payment.condition === "cash" ? settle(document, payment.payments) : [];
  const [row] = await tx
    .insert(receivable)
    .values({
      tenantId,
      branchId: document.branchId,
      documentId: document.id,
      customerId: document.customerId,
      currency: document.currency,
      exchangeRate: document.exchangeRate,
      amount: document.total,
      paid: payment.condition === "cash" ? document.total : "0.00",
      dueDate: agreed.at(-1)?.dueDate ?? document.issueDate,
    })
    .returning();
  if (!row) throw new Error("The receivable was not inserted");
  const own = { tenantId, receivableId: row.id };
  const instalments = agreed.length
    ? await tx
        .insert(receivableInstalment)
        .values(agreed.map((instalment, index) => ({ ...own, ...instalment, position: index + 1 })))
        .returning()
    : [];
  const payments = settled.length
    ? await tx
        .insert(receivablePayment)
        .values(settled.map((entry) => ({ ...own, ...entry, paidAt: document.soldAt, userId })))
        .returning()
    : [];
  const after = { document: `${document.series}-${document.number}`, ...row };
  await audit({ action: "receivable.created", entity: "receivable", entityId: row.id, after });
  return { receivable: row, instalments, payments };
}

/**
 * Saves payments, or what undoes them, and sets what their debts have been paid again from all of them.
 * The debts must be locked.
 */
export async function recordPayments(
  { tx, tenantId, userId }: Write,
  payments: Omit<typeof receivablePayment.$inferInsert, "tenantId" | "userId">[],
): Promise<ReceivableRow[]> {
  const rows = await tx
    .insert(receivablePayment)
    .values(payments.map((payment) => ({ ...payment, tenantId, userId })))
    .returning({ receivableId: receivablePayment.receivableId });
  const ids = rows.map(({ receivableId }) => receivableId);
  return tx
    .update(receivable)
    .set({
      paid: sql`(select sum(${receivablePayment.amount}) from ${receivablePayment}
        where ${receivablePayment.tenantId} = ${receivable.tenantId}
          and ${receivablePayment.receivableId} = ${receivable.id})`,
    })
    .where(and(eq(receivable.tenantId, tenantId), inArray(receivable.id, ids)))
    .returning();
}
