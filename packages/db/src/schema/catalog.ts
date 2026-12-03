import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { organization } from "./auth";
import { cents, id, tenantId, timestamps } from "./columns";
import { store } from "./tenancy";

export const connector = sqliteTable("connector", {
  id: id(),
  tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
  storeId: text("store_id").references(() => store.id),
  name: text("name").notNull(),
  type: text("type", { enum: ["sqlserver_agent", "rest_api"] }).notNull(),
  /** Encrypted JSON with adapter-specific settings (URLs, credentials, mappings). */
  config: text("config"),
  /** Hash of the token the store agent uses to push batches. */
  agentTokenHash: text("agent_token_hash"),
  status: text("status", { enum: ["active", "paused", "error"] })
    .notNull()
    .default("active"),
  lastSyncAt: integer("last_sync_at", { mode: "timestamp_ms" }),
  ...timestamps,
});

export const syncRun = sqliteTable(
  "sync_run",
  {
    id: id(),
    tenantId: tenantId(),
    connectorId: text("connector_id")
      .notNull()
      .references(() => connector.id, { onDelete: "cascade" }),
    mode: text("mode", { enum: ["incremental", "full"] }).notNull(),
    status: text("status", { enum: ["running", "succeeded", "failed"] })
      .notNull()
      .default("running"),
    received: integer("received").notNull().default(0),
    upserted: integer("upserted").notNull().default(0),
    deleted: integer("deleted").notNull().default(0),
    error: text("error"),
    startedAt: integer("started_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("sync_run_connector_idx").on(t.connectorId, t.startedAt)],
);

export const product = sqliteTable(
  "product",
  {
    id: id(),
    tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
    connectorId: text("connector_id").references(() => connector.id),
    externalId: text("external_id").notNull(),
    sku: text("sku"),
    barcode: text("barcode"),
    name: text("name").notNull(),
    description: text("description"),
    brand: text("brand"),
    category: text("category"),
    unit: text("unit"),
    price: cents("price"),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    /** Output of `buildSearchText` from @ticketya/search; indexed by `product_fts`. */
    searchText: text("search_text").notNull(),
    embeddingStatus: text("embedding_status", { enum: ["pending", "done", "skipped"] })
      .notNull()
      .default("pending"),
    sourceUpdatedAt: integer("source_updated_at", { mode: "timestamp_ms" }),
    lastSeenRunId: text("last_seen_run_id"),
    /** Per-tenant monotonic counter used as the register pull cursor. */
    version: integer("version").notNull(),
    ...timestamps,
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("product_external_idx").on(t.tenantId, t.connectorId, t.externalId),
    index("product_version_idx").on(t.tenantId, t.version),
    index("product_barcode_idx").on(t.tenantId, t.barcode),
    index("product_sku_idx").on(t.tenantId, t.sku),
  ],
);

/** Synonym group, e.g. `["grifo","llave","caño"]`, stored as a JSON array. */
export const synonym = sqliteTable("synonym", {
  id: id(),
  tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
  terms: text("terms", { mode: "json" }).$type<string[]>().notNull(),
  ...timestamps,
});

/** Per-tenant counters (e.g. `product_version`). */
export const tenantSequence = sqliteTable(
  "tenant_sequence",
  {
    tenantId: tenantId(),
    name: text("name").notNull(),
    value: integer("value").notNull().default(0),
  },
  (t) => [uniqueIndex("tenant_sequence_idx").on(t.tenantId, t.name)],
);
