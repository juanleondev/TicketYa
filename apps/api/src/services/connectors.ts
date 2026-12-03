import { createDb, type Database, schema } from "@ticketya/db";
import {
  type AdminConnector,
  type CreateConnectorRequest,
  newId,
  type RestApiConnectorConfig,
  restApiConnectorConfigSchema,
  type SyncRun,
} from "@ticketya/shared";
import { and, desc, eq, gt, isNull, lte, or } from "drizzle-orm";
import { getCatalogProvider, ProviderNotConfiguredError } from "../connectors";
import { chunk } from "../lib/chunk";
import { fail } from "../lib/errors";
import { sha256Hex } from "../lib/hash";
import { randomToken } from "../lib/tokens";
import type { Bindings, IngestMessage } from "../types";

const { connector, store, syncRun } = schema;

/** Products per queue message (and per `upsertProducts` call). */
export const SYNC_BATCH_SIZE = 100;
/** REST connectors are re-synced by the cron when their last sync is older than this. */
export const SYNC_INTERVAL_MS = 10 * 60_000;
// The cron fires every 10 minutes and `lastSyncAt` is set when the queue
// finishes, slightly after the tick; without slack every other tick is skipped.
const CRON_SLACK_MS = 60_000;

type ConnectorRow = typeof connector.$inferSelect;
type SyncRunRow = typeof syncRun.$inferSelect;

export function toSyncRun(row: SyncRunRow): SyncRun {
  return {
    id: row.id,
    connectorId: row.connectorId,
    mode: row.mode,
    status: row.status,
    received: row.received,
    upserted: row.upserted,
    deleted: row.deleted,
    error: row.error,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

function parseConfig(row: Pick<ConnectorRow, "config">): RestApiConnectorConfig | null {
  if (!row.config) return null;
  try {
    const parsed = restApiConnectorConfigSchema.safeParse(JSON.parse(row.config));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function lastRunOf(db: Database, tenantId: string, connectorId: string): Promise<SyncRunRow | undefined> {
  return db.query.syncRun.findFirst({
    where: and(eq(syncRun.tenantId, tenantId), eq(syncRun.connectorId, connectorId)),
    // UUIDv7 ids break ties between runs started in the same millisecond.
    orderBy: [desc(syncRun.startedAt), desc(syncRun.id)],
  });
}

function toAdminConnector(row: ConnectorRow, lastRun: SyncRunRow | undefined): AdminConnector {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    status: row.status,
    storeId: row.storeId,
    provider: row.type === "rest_api" ? (parseConfig(row)?.provider ?? null) : null,
    lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    lastRun: lastRun ? toSyncRun(lastRun) : null,
  };
}

export async function listConnectors(db: Database, tenantId: string): Promise<AdminConnector[]> {
  const rows = await db.select().from(connector).where(eq(connector.tenantId, tenantId)).orderBy(connector.createdAt);
  return Promise.all(rows.map(async (row) => toAdminConnector(row, await lastRunOf(db, tenantId, row.id))));
}

export async function getConnector(db: Database, tenantId: string, id: string): Promise<ConnectorRow> {
  const row = await db.query.connector.findFirst({
    where: and(eq(connector.tenantId, tenantId), eq(connector.id, id)),
  });
  if (!row) fail(404, "Conector no encontrado.");
  return row;
}

export async function createConnector(
  db: Database,
  tenantId: string,
  input: CreateConnectorRequest,
): Promise<{ connector: AdminConnector; agentToken: string | null }> {
  const id = newId();
  if (input.type === "sqlserver_agent") {
    if (input.storeId) {
      const found = await db.query.store.findFirst({
        where: and(eq(store.tenantId, tenantId), eq(store.id, input.storeId), isNull(store.deletedAt)),
        columns: { id: true },
      });
      if (!found) fail(404, "Tienda no encontrada.");
    }
    const agentToken = randomToken();
    const [row] = await db
      .insert(connector)
      .values({
        id,
        tenantId,
        name: input.name,
        type: "sqlserver_agent",
        storeId: input.storeId ?? null,
        agentTokenHash: await sha256Hex(agentToken),
      })
      .returning();
    if (!row) throw new Error("Connector insert returned no row");
    return { connector: toAdminConnector(row, undefined), agentToken };
  }

  const config: RestApiConnectorConfig = { provider: input.provider, revision: 0 };
  const [row] = await db
    .insert(connector)
    .values({ id, tenantId, name: input.name, type: "rest_api", config: JSON.stringify(config) })
    .returning();
  if (!row) throw new Error("Connector insert returned no row");
  return { connector: toAdminConnector(row, undefined), agentToken: null };
}

export async function listRuns(db: Database, tenantId: string, connectorId: string, limit: number): Promise<SyncRun[]> {
  const rows = await db
    .select()
    .from(syncRun)
    .where(and(eq(syncRun.tenantId, tenantId), eq(syncRun.connectorId, connectorId)))
    .orderBy(desc(syncRun.startedAt), desc(syncRun.id))
    .limit(limit);
  return rows.map(toSyncRun);
}

export async function markRunFailed(db: Database, tenantId: string, runId: string, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  await db
    .update(syncRun)
    .set({ status: "failed", error: message.slice(0, 1000), finishedAt: new Date() })
    .where(and(eq(syncRun.tenantId, tenantId), eq(syncRun.id, runId), eq(syncRun.status, "running")));
}

/**
 * Full sync of a `rest_api` connector: bumps `config.revision`, creates a
 * `sync_run`, fetches the provider catalog and enqueues it in batches of at
 * most 100 products (the last one `final`). The queue consumer upserts them
 * and finalizes the run. Throws `ProviderNotConfiguredError` (run failed) for
 * unknown providers.
 */
export async function startConnectorSync(
  env: Pick<Bindings, "INGEST_QUEUE">,
  db: Database,
  row: ConnectorRow,
): Promise<SyncRun> {
  const current = parseConfig(row);
  const config = current ? { ...current, revision: current.revision + 1 } : null;
  const runId = newId();

  const runInsert = db
    .insert(syncRun)
    .values({ id: runId, tenantId: row.tenantId, connectorId: row.id, mode: "full", startedAt: new Date() });
  if (config) {
    await db.batch([
      runInsert,
      db
        .update(connector)
        .set({ config: JSON.stringify(config) })
        .where(and(eq(connector.tenantId, row.tenantId), eq(connector.id, row.id))),
    ]);
  } else {
    await runInsert;
  }

  try {
    if (!config) throw new ProviderNotConfiguredError();
    const products = await getCatalogProvider(config.provider).fetchProducts(config);
    const batches = products.length > 0 ? chunk(products, SYNC_BATCH_SIZE) : [[]];
    for (const [i, part] of batches.entries()) {
      const message: IngestMessage = {
        tenantId: row.tenantId,
        connectorId: row.id,
        batch: {
          mode: "full",
          runId,
          index: i,
          final: i === batches.length - 1,
          // Every batch carries the total: whichever arrives first tells the consumer when the run is complete.
          totalBatches: batches.length,
          products: part,
        },
      };
      await env.INGEST_QUEUE.send(message);
    }
  } catch (error) {
    await markRunFailed(db, row.tenantId, runId, error);
    throw error;
  }

  const run = await db.query.syncRun.findFirst({ where: eq(syncRun.id, runId) });
  if (!run) throw new Error("Sync run disappeared");
  return toSyncRun(run);
}

/**
 * Whether the connector has a run in progress. Two full runs of one connector
 * at once would soft-delete each other's products, so manual and scheduled
 * syncs both check this. Runs stuck as `running` for longer than the sync
 * interval (e.g. lost queue messages) no longer block new syncs.
 */
export async function hasRunningSync(
  db: Database,
  tenantId: string,
  connectorId: string,
  now = Date.now(),
): Promise<boolean> {
  const running = await db.query.syncRun.findFirst({
    where: and(
      eq(syncRun.tenantId, tenantId),
      eq(syncRun.connectorId, connectorId),
      eq(syncRun.status, "running"),
      gt(syncRun.startedAt, new Date(now - SYNC_INTERVAL_MS)),
    ),
    columns: { id: true },
  });
  return running !== undefined;
}

/**
 * Cron: syncs active `rest_api` connectors whose last sync is older than 10
 * minutes (or never ran) and that have no run in progress.
 */
export async function runScheduledSyncs(env: Bindings, now = Date.now()): Promise<number> {
  const db = createDb(env.DB);
  const due = await db
    .select()
    .from(connector)
    .where(
      and(
        eq(connector.type, "rest_api"),
        eq(connector.status, "active"),
        or(isNull(connector.lastSyncAt), lte(connector.lastSyncAt, new Date(now - SYNC_INTERVAL_MS + CRON_SLACK_MS))),
      ),
    );

  let started = 0;
  for (const row of due) {
    if (await hasRunningSync(db, row.tenantId, row.id, now)) continue;
    try {
      await startConnectorSync(env, db, row);
      started++;
    } catch (error) {
      console.error("Scheduled connector sync failed", { connectorId: row.id, error });
    }
  }
  return started;
}
