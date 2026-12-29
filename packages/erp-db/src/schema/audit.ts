import { index, jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns";
import { tenantId } from "./tenant";

/** Who did what, when, and the values before and after. Append-only: the database rejects changes. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    tenantId: tenantId(),
    /** User id in TicketYa; null when the system did it (queues, scheduled jobs). */
    userId: text("user_id"),
    /** What happened, `<entity>.<verb>`: `company.updated`. */
    action: text("action").notNull(),
    /** Table of the changed row. */
    entity: text("entity").notNull(),
    entityId: text("entity_id").notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    ...timestamps,
  },
  // Sorted by id: `created_at` is when the transaction began, which may be before the change of
  // another transaction it had to wait for.
  (t) => [
    index("audit_log_entity_idx").on(t.tenantId, t.entity, t.entityId, t.id),
    index("audit_log_tenant_idx").on(t.tenantId, t.id),
  ],
);
