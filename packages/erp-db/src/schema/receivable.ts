import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { branch } from "./branch";
import { COLLECTION_METHODS, collection } from "./collection";
import { amount, exchangeRateValue, id, instant, timestamps } from "./columns";
import { party } from "./party";
import { salesDocument } from "./sales-document";
import { tenantId } from "./tenant";

/**
 * What a sale has to be paid. Every document has one: a cash sale is born paid. `paid` is the sum of its
 * payments, which are a ledger, and changes with them. Written by `apps/erp-api/src/services/receivables.ts`.
 */
export const receivable = pgTable(
  "receivable",
  {
    id: id(),
    tenantId: tenantId(),
    branchId: uuid("branch_id").notNull(),
    documentId: uuid("document_id").notNull(),
    /** Null only for a cash sale to someone who did not identify themselves. */
    customerId: uuid("customer_id"),
    currency: text("currency", { enum: ["PEN", "USD"] }).notNull(),
    /** Of the document. Null in soles. */
    exchangeRate: exchangeRateValue("exchange_rate"),
    amount: amount("amount").notNull(),
    paid: amount("paid").notNull(),
    /** What its credit notes, or undoing the sale, took off the debt: the sum of `reduces` in `receivable_credit`. */
    credited: amount("credited").notNull().default("0.00"),
    /** Of the last instalment; for a cash sale, the day it was issued. */
    dueDate: date("due_date").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("receivable_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("receivable_document_idx").on(t.tenantId, t.documentId),
    index("receivable_debt_idx").on(t.tenantId, t.customerId).where(sql`${t.paid} + ${t.credited} < ${t.amount}`),
    foreignKey({
      name: "receivable_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "receivable_document_fk",
      columns: [t.tenantId, t.documentId],
      foreignColumns: [salesDocument.tenantId, salesDocument.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "receivable_customer_fk",
      columns: [t.tenantId, t.customerId],
      foreignColumns: [party.tenantId, party.id],
    }).onDelete("restrict"),
    check(
      "receivable_amount_check",
      sql`${t.amount} > 0 and least(${t.paid}, ${t.credited}) >= 0 and ${t.paid} + ${t.credited} <= ${t.amount}`,
    ),
    check("receivable_customer_check", sql`${t.customerId} is not null or ${t.paid} = ${t.amount}`),
    check(
      "receivable_currency_check",
      sql`${t.currency} in ('PEN', 'USD') and (${t.currency} = 'PEN') = (${t.exchangeRate} is null)`,
    ),
  ],
);

/** When a credit sale is paid, as agreed and as SUNAT was told. A ledger. */
export const receivableInstalment = pgTable(
  "receivable_instalment",
  {
    id: id(),
    tenantId: tenantId(),
    receivableId: uuid("receivable_id").notNull(),
    position: integer("position").notNull(),
    amount: amount("amount").notNull(),
    dueDate: date("due_date").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("receivable_instalment_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("receivable_instalment_position_idx").on(t.tenantId, t.receivableId, t.position),
    foreignKey({
      name: "receivable_instalment_receivable_fk",
      columns: [t.tenantId, t.receivableId],
      foreignColumns: [receivable.tenantId, receivable.id],
    }).onDelete("restrict"),
    check("receivable_instalment_amount_check", sql`${t.position} > 0 and ${t.amount} > 0`),
  ],
);

/**
 * What a credit note did to the debt once SUNAT accepted it, or what undoing the whole sale did. A ledger:
 * one row says that it was applied, so it is never applied twice.
 */
export const receivableCredit = pgTable(
  "receivable_credit",
  {
    id: id(),
    tenantId: tenantId(),
    receivableId: uuid("receivable_id").notNull(),
    /** The credit note, or the sale itself if it was undone. */
    documentId: uuid("document_id").notNull(),
    /** What was still owed and is not any more. */
    reduces: amount("reduces").notNull(),
    /** What was already paid: money of the customer. */
    toReturn: amount("to_return").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("receivable_credit_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("receivable_credit_document_idx").on(t.tenantId, t.documentId),
    index("receivable_credit_receivable_idx").on(t.tenantId, t.receivableId),
    foreignKey({
      name: "receivable_credit_receivable_fk",
      columns: [t.tenantId, t.receivableId],
      foreignColumns: [receivable.tenantId, receivable.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "receivable_credit_document_fk",
      columns: [t.tenantId, t.documentId],
      foreignColumns: [salesDocument.tenantId, salesDocument.id],
    }).onDelete("restrict"),
    check(
      "receivable_credit_amount_check",
      sql`least(${t.reduces}, ${t.toReturn}) >= 0 and ${t.reduces} + ${t.toReturn} > 0`,
    ),
  ],
);

/** Money received. A ledger: voiding a collection adds a row that takes off each of its payments. */
export const receivablePayment = pgTable(
  "receivable_payment",
  {
    id: id(),
    tenantId: tenantId(),
    receivableId: uuid("receivable_id").notNull(),
    method: text("method", { enum: COLLECTION_METHODS }).notNull(),
    /** In the currency of the document. Below zero only when it undoes another. */
    amount: amount("amount").notNull(),
    /** Null when it was paid with the sale. */
    collectionId: uuid("collection_id"),
    /** The payment that this row undoes. */
    reversesId: uuid("reverses_id"),
    /** Operation number of a transfer, a wallet or a card. */
    reference: text("reference"),
    paidAt: instant("paid_at").notNull(),
    /** User id in TicketYa of who recorded it; null when the system did. */
    userId: text("user_id"),
    ...timestamps,
  },
  (t) => [
    unique("receivable_payment_tenant_id_key").on(t.tenantId, t.id),
    index("receivable_payment_receivable_idx").on(t.tenantId, t.receivableId),
    foreignKey({
      name: "receivable_payment_receivable_fk",
      columns: [t.tenantId, t.receivableId],
      foreignColumns: [receivable.tenantId, receivable.id],
    }).onDelete("restrict"),
    index("receivable_payment_collection_idx").on(t.tenantId, t.collectionId),
    uniqueIndex("receivable_payment_reverses_idx").on(t.tenantId, t.reversesId),
    foreignKey({
      name: "receivable_payment_collection_fk",
      columns: [t.tenantId, t.collectionId],
      foreignColumns: [collection.tenantId, collection.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "receivable_payment_reverses_fk",
      columns: [t.tenantId, t.reversesId],
      foreignColumns: [t.tenantId, t.id],
    }).onDelete("restrict"),
    check(
      "receivable_payment_check",
      sql`${t.amount} <> 0 and (${t.amount} < 0) = (${t.reversesId} is not null)
        and (${t.reversesId} is null or ${t.collectionId} is not null)
        and ${t.method} in ('cash', 'wallet', 'card', 'transfer', 'other', 'retention')`,
    ),
  ],
);
