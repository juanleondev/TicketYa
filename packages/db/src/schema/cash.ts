import { type AnySQLiteColumn, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { organization, user } from "./auth";
import { cents, id, tenantId, timestamps } from "./columns";
import { register, store } from "./tenancy";

/**
 * Cash put into or taken out of a register outside of sales (loans, expenses,
 * change). Created offline on the device like sale notes; voided, never edited.
 */
export const cashMovement = sqliteTable(
  "cash_movement",
  {
    /** UUIDv7 generated on the device. */
    id: id(),
    tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id),
    registerId: text("register_id")
      .notNull()
      .references(() => register.id),
    /** Seller who unlocked the POS with their PIN. */
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    direction: text("direction", { enum: ["in", "out"] }).notNull(),
    reason: text("reason", {
      enum: ["loan", "expense", "withdrawal", "other_out", "float", "loan_repayment", "other_in"],
    }).notNull(),
    /** Always positive; `direction` gives the sign. */
    amount: cents("amount"),
    counterparty: text("counterparty"),
    note: text("note"),
    /** The loan a `loan_repayment` pays back. */
    relatedMovementId: text("related_movement_id").references((): AnySQLiteColumn => cashMovement.id),
    status: text("status", { enum: ["active", "voided"] })
      .notNull()
      .default("active"),
    /** Device clock when the movement was recorded. */
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull(),
    /** Server clock when the movement was synced. */
    receivedAt: integer("received_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    voidedAt: integer("voided_at", { mode: "timestamp_ms" }),
    voidedBy: text("voided_by").references(() => user.id),
    voidReason: text("void_reason"),
    ...timestamps,
  },
  (t) => [
    index("cash_movement_register_idx").on(t.tenantId, t.registerId, t.occurredAt),
    index("cash_movement_reason_idx").on(t.tenantId, t.reason, t.status),
    index("cash_movement_related_idx").on(t.relatedMovementId),
  ],
);
