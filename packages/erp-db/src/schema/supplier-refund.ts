import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { branch } from "./branch";
import { amount, id, instant, softDelete, timestamps } from "./columns";
import { purchase } from "./purchase";
import { SUPPLIER_PAYMENT_METHODS } from "./supplier-payment";
import { tenantId } from "./tenant";

/**
 * Money that a supplier gave back for goods returned after they were paid, in the currency of the purchase. It never
 * changes: a mistake is voided and typed again.
 */
export const supplierRefund = pgTable(
  "supplier_refund",
  {
    id: id(),
    tenantId: tenantId(),
    branchId: uuid("branch_id").notNull(),
    purchaseId: uuid("purchase_id").notNull(),
    amount: amount("amount").notNull(),
    method: text("method", { enum: SUPPLIER_PAYMENT_METHODS }).notNull(),
    /** Number of the operation, and the bank. */
    reference: text("reference"),
    /** Day in Lima when the money came in. */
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
    unique("supplier_refund_tenant_id_key").on(t.tenantId, t.id),
    index("supplier_refund_purchase_idx").on(t.tenantId, t.purchaseId),
    index("supplier_refund_date_idx").on(t.tenantId, t.refundedDate),
    foreignKey({
      name: "supplier_refund_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "supplier_refund_purchase_fk",
      columns: [t.tenantId, t.purchaseId],
      foreignColumns: [purchase.tenantId, purchase.id],
    }).onDelete("restrict"),
    check(
      "supplier_refund_check",
      sql`${t.amount} > 0 and ${t.method} in ('cash', 'wallet', 'card', 'transfer', 'other')`,
    ),
    check("supplier_refund_void_check", sql`num_nulls(${t.voidedAt}, ${t.voidedBy}, ${t.voidReason}) in (0, 3)`),
  ],
);
