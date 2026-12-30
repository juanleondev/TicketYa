import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { branch } from "./branch";
import { amount, id, instant, softDelete, timestamps } from "./columns";
import { receivableCredit } from "./receivable";
import { tenantId } from "./tenant";

/** Without `retention`: that money went to SUNAT. */
export const REFUND_METHODS = ["cash", "wallet", "card", "transfer", "other"] as const;

/**
 * Money given back to a customer: part or all of the `to_return` of a credit, in the currency of its document. The
 * ones that are not void never add up to more than it. It never changes: a mistake is voided and typed again.
 */
export const customerRefund = pgTable(
  "customer_refund",
  {
    id: id(),
    tenantId: tenantId(),
    branchId: uuid("branch_id").notNull(),
    creditId: uuid("credit_id").notNull(),
    amount: amount("amount").notNull(),
    method: text("method", { enum: REFUND_METHODS }).notNull(),
    /** Number of the operation, and the bank. */
    reference: text("reference"),
    /** Day in Lima when the money went out. */
    refundedDate: date("refunded_date", { mode: "string" }).notNull(),
    /** User ids in TicketYa. */
    createdBy: text("created_by").notNull(),
    voidedAt: instant("voided_at"),
    voidedBy: text("voided_by"),
    voidReason: text("void_reason"),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("customer_refund_tenant_id_key").on(t.tenantId, t.id),
    index("customer_refund_credit_idx").on(t.tenantId, t.creditId),
    index("customer_refund_date_idx").on(t.tenantId, t.refundedDate),
    foreignKey({
      name: "customer_refund_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "customer_refund_credit_fk",
      columns: [t.tenantId, t.creditId],
      foreignColumns: [receivableCredit.tenantId, receivableCredit.id],
    }).onDelete("restrict"),
    check(
      "customer_refund_check",
      sql`${t.amount} > 0 and ${t.method} in ('cash', 'wallet', 'card', 'transfer', 'other')`,
    ),
    check("customer_refund_void_check", sql`num_nulls(${t.voidedAt}, ${t.voidedBy}, ${t.voidReason}) in (0, 3)`),
  ],
);
