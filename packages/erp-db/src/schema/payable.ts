import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { branch } from "./branch";
import { amount, id, softDelete, timestamps } from "./columns";
import { party } from "./party";
import { purchase } from "./purchase";
import { tenantId } from "./tenant";

/** What is owed to a supplier for one purchase. Its balance is always the sum of its movements. */
export const payable = pgTable(
  "payable",
  {
    id: id(),
    tenantId: tenantId(),
    branchId: uuid("branch_id").notNull(),
    supplierId: uuid("supplier_id").notNull(),
    purchaseId: uuid("purchase_id").notNull(),
    currency: text("currency", { enum: ["PEN", "USD"] }).notNull(),
    /** Day in Lima. */
    dueDate: date("due_date", { mode: "string" }).notNull(),
    /** The total of the purchase. */
    amount: amount("amount").notNull(),
    balance: amount("balance").notNull(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("payable_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("payable_purchase_idx").on(t.tenantId, t.purchaseId).where(sql`${t.deletedAt} is null`),
    index("payable_due_idx").on(t.tenantId, t.dueDate, t.id),
    foreignKey({
      name: "payable_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "payable_supplier_fk",
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [party.tenantId, party.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "payable_purchase_fk",
      columns: [t.tenantId, t.purchaseId],
      foreignColumns: [purchase.tenantId, purchase.id],
    }).onDelete("restrict"),
    check("payable_currency_check", sql`${t.currency} in ('PEN', 'USD')`),
    check("payable_amount_check", sql`${t.amount} >= 0`),
  ],
);

/** What changed a debt. Purchases and refunds add to it; credit notes and payments take from it. */
export const PAYABLE_REASONS = ["purchase", "supplier_credit_note", "supplier_payment", "supplier_refund"] as const;
export type PayableReason = (typeof PAYABLE_REASONS)[number];

/** Append-only: a void adds the opposite movement. Written only by `apps/erp-api/src/services/payables.ts`. */
export const payableMovement = pgTable(
  "payable_movement",
  {
    id: id(),
    tenantId: tenantId(),
    payableId: uuid("payable_id").notNull(),
    reason: text("reason", { enum: PAYABLE_REASONS }).notNull(),
    /** The document that moved it. */
    sourceId: uuid("source_id").notNull(),
    /** Positive when more is owed. */
    amount: amount("amount").notNull(),
    /** What was owed after this movement. */
    balance: amount("balance").notNull(),
    /** The movement this one undoes. */
    reversesId: uuid("reverses_id"),
    /** User id in TicketYa; null when the system did it. */
    userId: text("user_id"),
    ...timestamps,
  },
  (t) => [
    unique("payable_movement_tenant_id_key").on(t.tenantId, t.id),
    index("payable_movement_payable_idx").on(t.tenantId, t.payableId, t.id),
    // A payment moves the debt of several purchases, once each.
    uniqueIndex("payable_movement_source_idx")
      .on(t.tenantId, t.reason, t.sourceId, t.payableId)
      .where(sql`${t.reversesId} is null`),
    uniqueIndex("payable_movement_reverses_idx").on(t.tenantId, t.reversesId),
    foreignKey({
      name: "payable_movement_payable_fk",
      columns: [t.tenantId, t.payableId],
      foreignColumns: [payable.tenantId, payable.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "payable_movement_reverses_fk",
      columns: [t.tenantId, t.reversesId],
      foreignColumns: [t.tenantId, t.id],
    }).onDelete("restrict"),
    check(
      "payable_movement_reason_check",
      sql`${t.reason} in ('purchase', 'supplier_credit_note', 'supplier_payment', 'supplier_refund')`,
    ),
  ],
);
