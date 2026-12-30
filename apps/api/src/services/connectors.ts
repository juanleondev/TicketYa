import { createDb, type Database, schema } from "@ticketya/db";
import {
  type AdminConnector,
  type CreateConnectorRequest,
  newId,
  type RestApiConnectorConfig,
  restApiConnectorConfigSchema,
  type SaveSusiiConnectorRequest,
  type SusiiPreviewRequest,
  type SusiiPreviewResponse,
  type SyncRun,
} from "@ticketya/shared";
import { and, desc, eq, gt, gte, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { ERP_PROVIDER, getCatalogProvider, ProviderNotConfiguredError, type SourceEnv } from "../connectors";
import {
  hasPrice,
  isPurchaseField,
  numericFields,
  sampleSusii,
  suggestFields,
  susiiCurrency,
} from "../connectors/susii";
import { openSusiiConfig } from "../connectors/susii-provider";
import { chunk } from "../lib/chunk";
import { fail } from "../lib/errors";
import { sha256Hex } from "../lib/hash";
import { encryptSecret } from "../lib/secret-box";
import { randomToken } from "../lib/tokens";
import type { Bindings, IngestMessage } from "../types";
import { dueErpSync } from "./erp-schedule";

const { connector, store, syncRun } = schema;

/** Products per queue message (and per `upsertProducts` call). */
export const SYNC_BATCH_SIZE = 100;
/** REST connectors are re-synced by the cron when their last sync is older than this. */
export const SYNC_INTERVAL_MS = 10 * 60_000;
// The cron fires every 10 minutes and `lastSyncAt` is set when the queue
// finishes, slightly after the tick; without slack every other tick is skipped.
const CRON_SLACK_MS = 60_000;

export const SYNC_RUNNING = "Ya hay una sincronización en curso. Espera a que termine.";

export type ConnectorRow = typeof connector.$inferSelect;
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

export function parseConfig(row: Pick<ConnectorRow, "config">): RestApiConnectorConfig | null {
  if (!row.config) return null;
  try {
    const parsed = restApiConnectorConfigSchema.safeParse(JSON.parse(row.config));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function lastRunOf(db: Database, tenantId: string, connectorId: string): Promise<SyncRunRow | undefined> {
  return db.query.syncRun.findFirst({
    where: and(eq(syncRun.tenantId, tenantId), eq(syncRun.connectorId, connectorId)),
    // UUIDv7 ids break ties between runs started in the same millisecond.
    orderBy: [desc(syncRun.startedAt), desc(syncRun.id)],
  });
}

export function toAdminConnector(row: ConnectorRow, lastRun: SyncRunRow | undefined): AdminConnector {
  const config = row.type === "rest_api" ? parseConfig(row) : null;
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    status: row.status,
    storeId: row.storeId,
    provider: config?.provider ?? null,
    live: config?.susii
      ? {
          timeoutMs: config.timeoutMs ?? 1500,
          businessId: config.susii.businessId,
          priceField: config.susii.priceField,
          stockField: config.susii.stockField,
          usdRate: config.susii.usdRate ?? null,
        }
      : null,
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
  if ((await findErpConnector(db, tenantId))?.status === "active") {
    fail(409, "Tu catálogo viene del ERP. No puedes agregar otro conector.");
  }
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

/** The tenant's Susii connector (at most one). */
const findSusii = (db: Database, tenantId: string) => findByProvider(db, tenantId, "susii");
/** The tenant's ERP connector (at most one), also while it is paused. */
export const findErpConnector = (db: Database, tenantId: string) => findByProvider(db, tenantId, ERP_PROVIDER);

async function findByProvider(db: Database, tenantId: string, provider: string): Promise<ConnectorRow | undefined> {
  const rows = await db
    .select()
    .from(connector)
    .where(and(eq(connector.tenantId, tenantId), eq(connector.type, "rest_api")));
  return rows.find((row) => parseConfig(row)?.provider === provider);
}

type SusiiEnv = Pick<Bindings, "INGEST_QUEUE" | "BETTER_AUTH_SECRET" | "SUSII_API_URL">;

/** The token the admin typed, or the one already stored. */
async function susiiToken(
  env: SusiiEnv,
  tenantId: string,
  typed: string | undefined,
  row: ConnectorRow | undefined,
): Promise<string> {
  if (typed) return typed;
  const config = row ? parseConfig(row) : null;
  if (!config) fail(400, "Ingresa el token de Susii.");
  return (await openSusiiConfig(config, { env, tenantId })).account.token;
}

/** Checks the credentials and returns sample products for the admin to pick the price field. */
export async function previewSusii(
  env: SusiiEnv,
  db: Database,
  tenantId: string,
  input: SusiiPreviewRequest,
): Promise<SusiiPreviewResponse> {
  const token = await susiiToken(env, tenantId, input.token, await findSusii(db, tenantId));
  const { rows } = await sampleSusii(env.SUSII_API_URL, { businessId: input.businessId, token });
  // Dollar prices, if any, must be in the sample: they show whether the exchange rate is right.
  const dollars = rows.filter((row) => susiiCurrency(row) === "USD").slice(0, 2);
  const others = rows.filter((row) => !dollars.includes(row)).slice(0, 5 - dollars.length);
  const sample = [...others, ...dollars].map((row) => ({
    name: String(row.name ?? "Sin nombre"),
    code: row.code == null ? null : String(row.code),
    currency: susiiCurrency(row),
    values: numericFields(row),
  }));
  const fields = [...new Set(sample.flatMap((item) => Object.keys(item.values)))];
  const suggested = suggestFields(fields);
  return { fields, suggestedPriceField: suggested.price, suggestedStockField: suggested.stock, products: sample };
}

/**
 * Connects Susii or updates its settings, and starts a sync. The trial catalog
 * is retired: a store with its real products must not sell the sample ones. So is the ERP's.
 */
export async function saveSusiiConnector(
  env: SusiiEnv,
  db: Database,
  tenantId: string,
  input: SaveSusiiConnectorRequest,
): Promise<AdminConnector> {
  if (isPurchaseField(input.priceField)) fail(422, "Ese es el precio de compra. Elige el precio de venta.");
  const existing = await findSusii(db, tenantId);
  const token = await susiiToken(env, tenantId, input.token, existing);
  const { authScheme, rows } = await sampleSusii(env.SUSII_API_URL, { businessId: input.businessId, token });
  if (rows.length > 0 && !hasPrice(rows, input)) {
    fail(422, "Ese campo no trae el precio de los productos. Elige otro.");
  }

  const config: RestApiConnectorConfig = {
    ...((existing && parseConfig(existing)) ?? { revision: 0 }),
    provider: "susii",
    timeoutMs: input.timeoutMs,
    susii: {
      businessId: input.businessId,
      token: await encryptSecret(env.BETTER_AUTH_SECRET, tenantId, token),
      authScheme,
      priceField: input.priceField,
      stockField: input.stockField,
      usdRate: input.usdRate,
    },
  };
  const values = { config: JSON.stringify(config), status: "active" as const };
  const [row] = existing
    ? await db
        .update(connector)
        .set(values)
        .where(and(eq(connector.tenantId, tenantId), eq(connector.id, existing.id)))
        .returning()
    : await db
        .insert(connector)
        .values({ id: newId(), tenantId, name: "Susii", type: "rest_api", ...values })
        .returning();
  if (!row) throw new Error("Susii connector not saved");

  await pauseSources(db, tenantId, existing ? [ERP_PROVIDER] : [ERP_PROVIDER, "mock"]);
  if (!(await hasRunningSync(db, tenantId, row.id))) {
    // The credentials just worked; a failure here is recorded in the run and retried by the cron.
    await startConnectorSync(env, db, row).catch((error) => console.error("First Susii sync failed", error));
  }
  const saved = await getConnector(db, tenantId, row.id);
  return toAdminConnector(saved, await lastRunOf(db, tenantId, row.id));
}

/** Prefix of the runs that bring back the products of an agent. The other ids are UUIDs. */
const RESTORE = "restore_";

/**
 * Goes back to an agent that another source replaced. The sources that TicketYa asks, as the ERP, are paused,
 * and the queue brings back the products that the agent had: only its consumer may give them new versions.
 */
export async function resumeAgent(
  env: Pick<Bindings, "INGEST_QUEUE">,
  db: Database,
  tenantId: string,
  id: string,
): Promise<AdminConnector> {
  const agent = await getConnector(db, tenantId, id);
  if (agent.type !== "sqlserver_agent") fail(400, "Solo se puede volver a usar un agente SQL Server.");
  if (agent.status === "paused") {
    const runId = `${RESTORE}${newId()}`;
    const ofTenant = eq(connector.tenantId, tenantId);
    await db.batch([
      db.insert(syncRun).values({ id: runId, tenantId, connectorId: id, mode: "incremental", startedAt: new Date() }),
      db
        .update(connector)
        .set({ status: "active" })
        .where(and(ofTenant, eq(connector.id, id))),
      db
        .update(connector)
        .set({ status: "paused" })
        .where(and(ofTenant, eq(connector.type, "rest_api"))),
    ]);
    // Until it is done, the registers keep what they had. If it is lost, the cron sends it again.
    await sendRestore(env, { tenantId, connectorId: id, runId }).catch((error) =>
      console.error("Restore not queued", { connectorId: id, error }),
    );
  }
  return toAdminConnector(await getConnector(db, tenantId, id), await lastRunOf(db, tenantId, id));
}

const sendRestore = (
  env: Pick<Bindings, "INGEST_QUEUE">,
  { tenantId, connectorId, runId }: { tenantId: string; connectorId: string; runId: string },
) =>
  env.INGEST_QUEUE.send({
    tenantId,
    connectorId,
    restore: true,
    batch: { mode: "incremental", runId, index: 0, final: true, totalBatches: 1, products: [] },
  });

/** Cron: sends again the returns to an agent that failed or never ended. After a day, its nightly full copy did it. */
export async function retryRestores(env: Bindings, now = Date.now()): Promise<number> {
  const pending = await createDb(env.DB)
    .select({ tenantId: syncRun.tenantId, connectorId: syncRun.connectorId, runId: syncRun.id })
    .from(syncRun)
    .innerJoin(connector, eq(connector.id, syncRun.connectorId))
    .where(
      and(
        gte(syncRun.id, RESTORE),
        lt(syncRun.id, `${RESTORE}~`),
        ne(syncRun.status, "succeeded"),
        eq(connector.status, "active"),
        gt(syncRun.startedAt, new Date(now - 24 * 60 * 60_000)),
        lte(syncRun.startedAt, new Date(now - SYNC_INTERVAL_MS + CRON_SLACK_MS)),
      ),
    );
  for (const run of pending) await sendRestore(env, run);
  return pending.length;
}

/**
 * Pauses the connectors of these providers. Their products are removed when the new source finishes its
 * full copy (`removeReplacedProducts`), so that registers are never left without a catalog.
 */
async function pauseSources(db: Database, tenantId: string, providers: string[]): Promise<void> {
  const rows = await db
    .select()
    .from(connector)
    .where(and(eq(connector.tenantId, tenantId), eq(connector.type, "rest_api"), eq(connector.status, "active")));
  for (const row of rows) {
    if (!providers.includes(parseConfig(row)?.provider ?? "")) continue;
    await db
      .update(connector)
      .set({ status: "paused" })
      .where(and(eq(connector.tenantId, tenantId), eq(connector.id, row.id)));
  }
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

/** Changes part of `config.erp` without touching the rest: a notice of the ERP can arrive during a sync. */
export function patchErpConfig(values: NonNullable<RestApiConnectorConfig["erp"]>) {
  return sql`json_set(${connector.config}, '$.erp',
    json(json_patch(coalesce(json_extract(${connector.config}, '$.erp'), '{}'), ${JSON.stringify(values)})))`;
}

/**
 * Sync of a `rest_api` connector: bumps `config.revision`, creates a
 * `sync_run`, fetches the provider catalog and enqueues it in batches of at
 * most 100 products (the last one `final`). The queue consumer upserts them
 * and finalizes the run. `incremental` only asks for what changed since the
 * last one, where the provider can tell. `onFetched` runs once the provider has
 * answered with everything and before anything is enqueued. Throws `ProviderNotConfiguredError` (run failed) for
 * unknown providers.
 */
export async function startConnectorSync(
  env: Pick<Bindings, "INGEST_QUEUE"> & SourceEnv,
  db: Database,
  row: ConnectorRow,
  wanted: "full" | "incremental" = "full",
  onFetched?: () => Promise<unknown>,
): Promise<SyncRun> {
  const current = parseConfig(row);
  const config = current ? { ...current, revision: current.revision + 1 } : null;
  const cursor = (wanted === "incremental" && config?.erp?.cursor) || null;
  const mode = cursor === null ? "full" : "incremental";
  const runId = newId();
  const mine = and(eq(connector.tenantId, row.tenantId), eq(connector.id, row.id));

  const runInsert = db
    .insert(syncRun)
    .values({ id: runId, tenantId: row.tenantId, connectorId: row.id, mode, startedAt: new Date() });
  if (config) {
    await db.batch([
      runInsert,
      db
        .update(connector)
        .set({ config: sql`json_set(${connector.config}, '$.revision', ${config.revision})` })
        .where(mine),
    ]);
  } else {
    await runInsert;
  }

  try {
    if (!config) throw new ProviderNotConfiguredError();
    const provider = getCatalogProvider(config.provider);
    const context = { env, tenantId: row.tenantId };
    const startedAt = Date.now();
    const changes = await provider.fetchChanges?.(config, context, cursor);
    const products = changes?.products ?? (await provider.fetchProducts(config, context));
    await onFetched?.();
    const batches = products.length > 0 ? chunk(products, SYNC_BATCH_SIZE) : [[]];
    for (const [i, part] of batches.entries()) {
      const message: IngestMessage = {
        tenantId: row.tenantId,
        connectorId: row.id,
        sync: true,
        batch: {
          mode,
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
    if (changes) {
      // If the queue fails later, so does the run, and the next sync is a full one.
      const state = { cursor: changes.cursor, startedAt, ...(mode === "full" && { fullAt: startedAt }) };
      await db
        .update(connector)
        .set({ config: patchErpConfig(state) })
        .where(mine);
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
 * minutes (or never ran) and that have no run in progress. The ERP is only
 * asked when it has something to say, see `dueErpSync`.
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
      const config = parseConfig(row);
      const mode =
        config?.provider === ERP_PROVIDER
          ? dueErpSync(config, await lastRunOf(db, row.tenantId, row.id), now)
          : ("full" as const);
      if (!mode) continue;
      await startConnectorSync(env, db, row, mode);
      started++;
    } catch (error) {
      console.error("Scheduled connector sync failed", { connectorId: row.id, error });
    }
  }
  return started;
}
