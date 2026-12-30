import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { branch } from "./branch";
import { amount, id, instant, softDelete, timestamps } from "./columns";
import { party } from "./party";
import { tenantId } from "./tenant";

/**
 * The kinds of TicketYa's register, and `retention`: the part of the IGV that a retention agent pays to
 * SUNAT instead of paying it to the seller.
 */
export const COLLECTION_METHODS = ["cash", "wallet", "card", "transfer", "other", "retention"] as const;

/**
 * Money that a customer paid for documents of one branch, all in its currency. How it was spread is in the
 * `receivable_payment` rows with its id. It never changes: a mistake is voided and typed again.
 */
export const collection = pgTable(
  "collection",
  {
    id: id(),
    tenantId: tenantId(),
    branchId: uuid("branch_id").notNull(),
    customerId: uuid("customer_id").notNull(),
    currency: text("currency", { enum: ["PEN", "USD"] }).notNull(),
    method: text("method", { enum: COLLECTION_METHODS }).notNull(),
    /** Number of the operation, the check or the retention receipt, and the bank. */
    reference: text("reference"),
    /** Day in Lima when the money came in. */
    receivedDate: date("received_date", { mode: "string" }).notNull(),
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
    unique("collection_tenant_id_key").on(t.tenantId, t.id),
    index("collection_customer_idx").on(t.tenantId, t.customerId, t.receivedDate),
    index("collection_date_idx").on(t.tenantId, t.receivedDate),
    foreignKey({
      name: "collection_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "collection_customer_fk",
      columns: [t.tenantId, t.customerId],
      foreignColumns: [party.tenantId, party.id],
    }).onDelete("restrict"),
    check(
      "collection_check",
      sql`${t.total} > 0 and ${t.currency} in ('PEN', 'USD')
        and ${t.method} in ('cash', 'wallet', 'card', 'transfer', 'other', 'retention')`,
    ),
    check("collection_void_check", sql`num_nulls(${t.voidedAt}, ${t.voidedBy}, ${t.voidReason}) in (0, 3)`),
  ],
);
