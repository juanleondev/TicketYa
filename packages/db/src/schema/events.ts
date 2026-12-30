import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { id, tenantId } from "./columns";

/**
 * Outbox of business events. The sales of a business with the ERP are delivered to it
 * (apps/api/src/services/erp-delivery.ts); the delivery columns of any other event stay empty.
 */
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
    /** Last time the queue accepted it. It is delivered only when `confirmedAt` is set. */
    publishedAt: integer("published_at", { mode: "timestamp_ms" }),
    /** When the ERP answered that it has it. Until then it is sent again, less and less often. */
    confirmedAt: integer("confirmed_at", { mode: "timestamp_ms" }),
    /**
     * `review`: someone has to decide whether the ERP gets it. `left_out`: they decided it does not,
     * and can change their mind. `skipped`: it is from before the ERP and never will. Clearing it is
     * not enough to send the event: without `nextDeliveryAt` it is classified again.
     */
    deliveryHold: text("delivery_hold", { enum: ["review", "left_out", "skipped"] }),
    deliveryAttempts: integer("delivery_attempts").notNull().default(0),
    /** When to send it (again). Null until the publisher decides whether it has to be sent. */
    nextDeliveryAt: integer("next_delivery_at", { mode: "timestamp_ms" }),
    /** What went wrong the last time; cleared when the queue accepts it. */
    deliveryError: text("delivery_error", { enum: ["queue_failed", "invalid", "too_large", "dead_letter"] }),
  },
  (t) => [
    index("domain_event_pending_idx").on(t.publishedAt, t.createdAt),
    index("domain_event_delivery_idx")
      .on(t.tenantId, t.type, t.nextDeliveryAt)
      .where(sql`${t.confirmedAt} is null and ${t.deliveryHold} is null`),
    index("domain_event_hold_idx")
      .on(t.tenantId, t.deliveryHold, t.createdAt)
      .where(sql`${t.deliveryHold} is not null`),
    index("domain_event_aggregate_idx").on(t.tenantId, t.aggregateId),
  ],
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
