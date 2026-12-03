import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { id, tenantId } from "./columns";

/** Outbox of business events, later delivered as ERP webhooks through Queues. */
export const domainEvent = sqliteTable(
  "domain_event",
  {
    id: id(),
    tenantId: tenantId(),
    type: text("type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    payload: text("payload", { mode: "json" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    publishedAt: integer("published_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("domain_event_pending_idx").on(t.publishedAt, t.createdAt)],
);

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: id(),
    tenantId: tenantId(),
    userId: text("user_id"),
    registerId: text("register_id"),
    action: text("action").notNull(),
    entity: text("entity").notNull(),
    entityId: text("entity_id"),
    data: text("data", { mode: "json" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [index("audit_log_entity_idx").on(t.tenantId, t.entity, t.entityId)],
);
