import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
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
    /** Distinct batches processed so far (see `sync_run_batch`). */
    batches: integer("batches").notNull().default(0),
    /**
     * Batches the run consists of, known once the final batch (agents) or any
     * batch (server syncs) arrived. The run is finalized when `batches` reaches it.
     */
    expectedBatches: integer("expected_batches"),
    error: text("error"),
    startedAt: integer("started_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("sync_run_connector_idx").on(t.connectorId, t.startedAt)],
);

/**
 * Batches of a sync run already processed by the ingest consumer. Queues
 * deliver at least once and agents may resend a batch, so the run counters
 * only count a batch the first time it is recorded here.
 */
export const syncRunBatch = sqliteTable(
  "sync_run_batch",
  {
    tenantId: tenantId(),
    runId: text("run_id")
      .notNull()
      .references(() => syncRun.id, { onDelete: "cascade" }),
    batchIndex: integer("batch_index").notNull(),
    received: integer("received").notNull().default(0),
    upserted: integer("upserted").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.runId, t.batchIndex] })],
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
    /** Second code in the source system, e.g. the supplier's code. */
    alias: text("alias"),
    name: text("name").notNull(),
    description: text("description"),
    brand: text("brand"),
    category: text("category"),
    unit: text("unit"),
    price: cents("price"),
    /** Original price in US cents when the source has it in dollars. */
    priceUsd: integer("price_usd"),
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
    index("product_alias_idx").on(t.tenantId, t.alias),
    // Products waiting for Workers AI embeddings after an ingest.
    index("product_embedding_idx").on(t.tenantId, t.embeddingStatus),
  ],
);

/**
 * Two businesses that agreed to show each other their products, sale prices and
 * stock. One owner creates a one-time code (`tenantId`), the other one enters
 * it (`partnerTenantId`); either side can end it.
 */
export const catalogShare = sqliteTable(
  "catalog_share",
  {
    id: id(),
    tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
    partnerTenantId: text("partner_tenant_id").references(() => organization.id, { onDelete: "cascade" }),
    /** SHA-256 hex of the invite code; cleared once accepted or revoked. */
    inviteCodeHash: text("invite_code_hash"),
    inviteExpiresAt: integer("invite_expires_at", { mode: "timestamp_ms" }).notNull(),
    acceptedAt: integer("accepted_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("catalog_share_code_idx").on(t.inviteCodeHash),
    index("catalog_share_tenant_idx").on(t.tenantId),
    index("catalog_share_partner_idx").on(t.partnerTenantId),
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
