import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { branch } from "./branch";
import { amount, id, instant, softDelete, timestamps } from "./columns";
import { party } from "./party";
import { tenantId } from "./tenant";

/** The kinds of TicketYa's register. */
export const SUPPLIER_PAYMENT_METHODS = ["cash", "wallet", "card", "transfer", "other"] as const;

/**
 * Money paid to a supplier for purchases of one branch, all in its currency. How it was spread is in the
 * `payable_movement` rows with its id. It never changes: a mistake is voided and typed again.
 */
export const supplierPayment = pgTable(
  "supplier_payment",
  {
    id: id(),
    tenantId: tenantId(),
    branchId: uuid("branch_id").notNull(),
    supplierId: uuid("supplier_id").notNull(),
    currency: text("currency", { enum: ["PEN", "USD"] }).notNull(),
    method: text("method", { enum: SUPPLIER_PAYMENT_METHODS }).notNull(),
    /** Number of the operation or the check, and the bank. */
    reference: text("reference"),
    /** Day in Lima when the money went out. */
    paidDate: date("paid_date", { mode: "string" }).notNull(),
    total: amount("total").notNull(),
    /** User ids in TicketYa. */
    createdBy: text("created_by").notNull(),
    voidedAt: instant("voided_at"),
    voidedBy: text("voided_by"),
    voidReason: text("void_reason"),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("supplier_payment_tenant_id_key").on(t.tenantId, t.id),
    index("supplier_payment_supplier_idx").on(t.tenantId, t.supplierId, t.paidDate),
    index("supplier_payment_date_idx").on(t.tenantId, t.paidDate),
    foreignKey({
      name: "supplier_payment_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "supplier_payment_supplier_fk",
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [party.tenantId, party.id],
    }).onDelete("restrict"),
    check(
      "supplier_payment_check",
      sql`${t.total} > 0 and ${t.currency} in ('PEN', 'USD')
        and ${t.method} in ('cash', 'wallet', 'card', 'transfer', 'other')`,
    ),
    check("supplier_payment_void_check", sql`num_nulls(${t.voidedAt}, ${t.voidedBy}, ${t.voidReason}) in (0, 3)`),
  ],
);
