import { json, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns";

/** Answers of writes sent with an `Idempotency-Key`, returned again when the request is repeated. */
export const idempotencyKey = pgTable(
  "idempotency_key",
  {
    id: id(),
    /** No foreign key: the request that creates the company of a tenant also saves its key. */
    tenantId: text("tenant_id").notNull(),
    key: text("key").notNull(),
    /** SHA-256 of the request: the same key with another request is an error, not a repetition. */
    requestHash: text("request_hash").notNull(),
    /** `json`, not `jsonb`, to answer exactly the same text. */
    response: json("response"),
    ...timestamps,
  },
  (t) => [uniqueIndex("idempotency_key_tenant_idx").on(t.tenantId, t.key)],
);
