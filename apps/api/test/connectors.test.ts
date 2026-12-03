import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createDb, schema } from "@ticketya/db";
import type { ConnectorsResponse, SyncRunsResponse, TriggerSyncResponse } from "@ticketya/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getCatalogProvider, ProviderNotConfiguredError } from "../src/connectors";
import { ean13, MOCK_CATALOG_SIZE, mockCatalog } from "../src/connectors/mock";
import worker from "../src/index";
import { pullProducts, upsertProducts } from "../src/services/catalog";
import { runScheduledSyncs, startConnectorSync } from "../src/services/connectors";
import type { IngestMessage } from "../src/types";
import { createFakeQueue } from "./fakes";
import { createOnboardedOwner } from "./helpers";
import { seedTenant } from "./seed";

const db = createDb(env.DB);

async function seedRestConnector(config: object = { provider: "mock", revision: 0 }, lastSyncAt: number | null = null) {
  const { tenantId } = await seedTenant();
  const id = `conn_${crypto.randomUUID()}`;
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO connector (id, tenant_id, name, type, config, status, last_sync_at, created_at, updated_at) VALUES (?, ?, 'Mock', 'rest_api', ?, 'active', ?, ?, ?)",
  )
    .bind(id, tenantId, JSON.stringify(config), lastSyncAt, now, now)
    .run();
  const row = await db.query.connector.findFirst({ where: eq(schema.connector.id, id) });
  if (!row) throw new Error("Connector not seeded");
  return { tenantId, connector: row };
}

/** Delivers messages through the Worker's queue handler and returns the ack/retry outcome. */
async function deliver(messages: IngestMessage[]) {
  const batch = createMessageBatch<IngestMessage>(
    "ticketya-ingest-dev",
    messages.map((body, i) => ({ id: `msg-${i}-${crypto.randomUUID()}`, timestamp: new Date(), attempts: 1, body })),
  );
  const ctx = createExecutionContext();
  await worker.queue(batch, env);
  return getQueueResult(batch, ctx);
}

/** Marks the sync started by onboarding as finished, as if the queue had already processed it. */
async function settleOnboardingSync(connectorId: string) {
  await env.DB.prepare("UPDATE sync_run SET status = 'succeeded' WHERE connector_id = ? AND status = 'running'")
    .bind(connectorId)
    .run();
}

const runOf = (runId: string) => db.query.syncRun.findFirst({ where: eq(schema.syncRun.id, runId) });

describe("mock catalog provider", () => {
  it("is deterministic per revision and returns a realistic catalog", () => {
    const catalog = mockCatalog(0);
    expect(catalog).toEqual(mockCatalog(0));
    expect(catalog).toHaveLength(MOCK_CATALOG_SIZE);
    expect(new Set(catalog.map((p) => p.externalId)).size).toBe(MOCK_CATALOG_SIZE);
    expect(new Set(catalog.map((p) => p.sku)).size).toBe(MOCK_CATALOG_SIZE);
    for (const product of catalog) {
      expect(product.barcode).toMatch(/^775\d{10}$/);
      expect(ean13(product.barcode?.slice(0, 12) ?? "")).toBe(product.barcode);
      expect(product.price).toBeGreaterThan(0);
      expect(Number.isInteger(product.price)).toBe(true);
    }
    const inactive = catalog.filter((p) => !p.active).length;
    expect(inactive).toBeGreaterThan(0);
    expect(inactive).toBeLessThan(30);
    expect(new Set(catalog.map((p) => p.category))).toEqual(
      new Set(["Plumbing", "Electrical", "Tools", "Fasteners", "Paint", "Construction", "Garden", "Safety", "Locks"]),
    );
  });

  it("varies about 5% of the prices with the revision", () => {
    const base = mockCatalog(0);
    const next = mockCatalog(1);
    const changed = next.filter((p, i) => p.price !== base[i]?.price).length;
    expect(changed).toBeGreaterThanOrEqual(5);
    expect(changed).toBeLessThanOrEqual(30);
    expect(next.map(({ price: _, ...rest }) => rest)).toEqual(base.map(({ price: _, ...rest }) => rest));
    expect(mockCatalog(4)).toEqual(base);
  });

  it("throws for unknown providers", () => {
    expect(() => getCatalogProvider("acme")).toThrow("Provider not configured");
  });
});

describe("connector sync", () => {
  it("enqueues full batches and the consumer finalizes the run, even when the final batch arrives first", async () => {
    const { tenantId, connector } = await seedRestConnector();
    // A product the provider no longer returns.
    await upsertProducts(db, tenantId, connector.id, "older-run", [
      { externalId: "DISCONTINUED", name: "Discontinued item", price: 100, active: true },
    ]);

    const { queue, sent } = createFakeQueue();
    const run = await startConnectorSync({ INGEST_QUEUE: queue }, db, connector);
    expect(run).toMatchObject({ status: "running", mode: "full", received: 0 });
    expect(
      sent.map((m) => [m.batch.products.length, m.batch.index, m.batch.final, m.batch.mode, m.batch.totalBatches]),
    ).toEqual([
      [100, 0, false, "full", 3],
      [100, 1, false, "full", 3],
      [100, 2, true, "full", 3],
    ]);
    const updated = await db.query.connector.findFirst({ where: eq(schema.connector.id, connector.id) });
    expect(JSON.parse(updated?.config ?? "{}")).toEqual({ provider: "mock", revision: 1 });

    const [first, second, last] = sent as [IngestMessage, IngestMessage, IngestMessage];
    expect((await deliver([last])).explicitAcks).toHaveLength(1);
    expect(await runOf(run.id)).toMatchObject({ status: "running", received: 100 });

    // An at-least-once redelivery of a batch is counted once and does not complete the run early.
    expect((await deliver([last, first])).explicitAcks).toHaveLength(2);
    expect(await runOf(run.id)).toMatchObject({ status: "running", received: 200, batches: 2, expectedBatches: 3 });

    const result = await deliver([second, first]);
    expect(result.explicitAcks).toHaveLength(2);
    expect(result.retryMessages).toEqual([]);
    expect(await runOf(run.id)).toMatchObject({ status: "succeeded", received: 300, upserted: 300, deleted: 1 });

    const rows = await env.DB.prepare(
      "SELECT external_id, version, deleted_at FROM product WHERE tenant_id = ? ORDER BY version",
    )
      .bind(tenantId)
      .all<{ external_id: string; version: number; deleted_at: number | null }>();
    expect(rows.results).toHaveLength(301);
    expect(new Set(rows.results.map((r) => r.version)).size).toBe(301);
    const discontinued = rows.results.find((r) => r.external_id === "DISCONTINUED");
    expect(discontinued?.deleted_at).not.toBeNull();
    expect(discontinued?.version).toBe(Math.max(...rows.results.map((r) => r.version)));
    expect(rows.results.filter((r) => r.deleted_at !== null)).toHaveLength(1);

    const synced = await db.query.connector.findFirst({ where: eq(schema.connector.id, connector.id) });
    expect(synced?.lastSyncAt).toBeInstanceOf(Date);

    // The next revision only bumps the versions of products whose price changed.
    const { cursor } = await pullProducts(db, tenantId, { cursor: 0, limit: 1000 });
    const next = createFakeQueue();
    const nextRun = await startConnectorSync({ INGEST_QUEUE: next.queue }, db, synced ?? connector);
    await deliver(next.sent);
    const finished = await runOf(nextRun.id);
    const changedPrices = mockCatalog(2).filter((p, i) => p.price !== mockCatalog(1)[i]?.price).length;
    expect(finished).toMatchObject({ status: "succeeded", received: 300, upserted: changedPrices, deleted: 0 });
    const delta = await pullProducts(db, tenantId, { cursor, limit: 1000 });
    expect(delta.products).toHaveLength(changedPrices);
  });

  it("marks the run failed for unknown providers", async () => {
    const { connector } = await seedRestConnector({ provider: "acme", revision: 0 });
    const { queue, sent } = createFakeQueue();
    await expect(startConnectorSync({ INGEST_QUEUE: queue }, db, connector)).rejects.toBeInstanceOf(
      ProviderNotConfiguredError,
    );
    expect(sent).toEqual([]);
    const run = await db.query.syncRun.findFirst({ where: eq(schema.syncRun.connectorId, connector.id) });
    expect(run).toMatchObject({ status: "failed", error: "Provider not configured" });
  });

  it("finalizes agent runs on the final batch", async () => {
    const { tenantId, connectorId } = await seedTenant();
    const runId = crypto.randomUUID();
    await deliver([
      {
        tenantId,
        connectorId,
        batch: {
          mode: "incremental",
          runId,
          index: 0,
          final: true,
          totalBatches: 1,
          products: [{ externalId: "1", name: "Claw hammer", price: 2990, active: true }],
        },
      },
    ]);
    expect(await runOf(runId)).toMatchObject({ status: "succeeded", mode: "incremental", received: 1, upserted: 1 });
  });

  it("does not finalize a full agent run whose final batch overtook the others", async () => {
    const { tenantId, connectorId } = await seedTenant();
    const hammer = { externalId: "1", name: "Claw hammer", price: 2990, active: true };
    const saw = { externalId: "2", name: "Hand saw", price: 3990, active: true };
    await upsertProducts(db, tenantId, connectorId, "previous-run", [hammer, saw]);

    const runId = crypto.randomUUID();
    const batch = (index: number, products: (typeof hammer)[]): IngestMessage => ({
      tenantId,
      connectorId,
      batch: { mode: "full", runId, index, final: index === 1, totalBatches: index === 1 ? 2 : undefined, products },
    });
    await deliver([batch(1, [saw])]);
    // The hammer is still in flight in batch 0: it must not be soft-deleted.
    expect(await runOf(runId)).toMatchObject({ status: "running", batches: 1, expectedBatches: 2 });
    const deletedNow = await env.DB.prepare(
      "SELECT count(*) AS n FROM product WHERE tenant_id = ? AND deleted_at IS NOT NULL",
    )
      .bind(tenantId)
      .first<{ n: number }>();
    expect(deletedNow?.n).toBe(0);

    await deliver([batch(0, [hammer])]);
    expect(await runOf(runId)).toMatchObject({ status: "succeeded", received: 2, deleted: 0 });
  });

  it("lets only the latest run of a connector soft-delete products", async () => {
    const { tenantId, connector } = await seedRestConnector();
    const older = createFakeQueue();
    const olderRun = await startConnectorSync({ INGEST_QUEUE: older.queue }, db, connector);
    const refreshed = await db.query.connector.findFirst({ where: eq(schema.connector.id, connector.id) });
    const newer = createFakeQueue();
    const newerRun = await startConnectorSync({ INGEST_QUEUE: newer.queue }, db, refreshed ?? connector);

    // The newer run's first batch lands before the older run's last one.
    const [newerFirst, ...newerRest] = newer.sent as [IngestMessage, ...IngestMessage[]];
    const [olderFirst, olderSecond, olderLast] = older.sent as [IngestMessage, IngestMessage, IngestMessage];
    await deliver([olderFirst, olderSecond]);
    await deliver([newerFirst]);
    await deliver([olderLast]);
    expect(await runOf(olderRun.id)).toMatchObject({ status: "succeeded", deleted: 0 });
    const deleted = await env.DB.prepare(
      "SELECT count(*) AS n FROM product WHERE tenant_id = ? AND deleted_at IS NOT NULL",
    )
      .bind(tenantId)
      .first<{ n: number }>();
    expect(deleted?.n).toBe(0);

    await deliver(newerRest);
    expect(await runOf(newerRun.id)).toMatchObject({ status: "succeeded", received: 300 });
  });

  it("is triggered by the cron for due connectors only", async () => {
    const due = await seedRestConnector();
    const recent = await seedRestConnector({ provider: "mock", revision: 0 }, Date.now() - 60_000);
    const { queue, sent } = createFakeQueue();
    await runScheduledSyncs({ ...env, INGEST_QUEUE: queue });
    const connectorIds = new Set(sent.map((m) => m.connectorId));
    expect(connectorIds.has(due.connector.id)).toBe(true);
    expect(connectorIds.has(recent.connector.id)).toBe(false);

    // A run in progress is not started twice.
    const again = createFakeQueue();
    await runScheduledSyncs({ ...env, INGEST_QUEUE: again.queue });
    expect(again.sent.some((m) => m.connectorId === due.connector.id)).toBe(false);
  });
});

describe("admin connector routes", () => {
  it("triggers a sync and lists its runs", async () => {
    const { client, onboarding } = await createOnboardedOwner();
    await settleOnboardingSync(onboarding.connectorId);
    const { run } = await client.json<TriggerSyncResponse>(
      `/v1/admin/connectors/${onboarding.connectorId}/sync`,
      { method: "POST" },
      202,
    );
    expect(run).toMatchObject({ connectorId: onboarding.connectorId, status: "running", mode: "full" });
    const { runs } = await client.json<SyncRunsResponse>(`/v1/admin/connectors/${onboarding.connectorId}/runs`);
    expect(runs[0]?.id).toBe(run.id);
    const { connectors } = await client.json<ConnectorsResponse>("/v1/admin/connectors");
    expect(connectors[0]?.lastRun).not.toBeNull();
  });

  it("answers 409 while a sync of the connector is still running", async () => {
    const { client, onboarding } = await createOnboardedOwner();
    // Onboarding enqueued a first sync; keep it running as if the queue had not processed it yet.
    await env.DB.prepare("UPDATE sync_run SET status = 'running', finished_at = NULL WHERE connector_id = ?")
      .bind(onboarding.connectorId)
      .run();
    const busy = await client.fetch(`/v1/admin/connectors/${onboarding.connectorId}/sync`, { method: "POST" });
    expect(busy.status).toBe(409);

    await settleOnboardingSync(onboarding.connectorId);
    const ok = await client.fetch(`/v1/admin/connectors/${onboarding.connectorId}/sync`, { method: "POST" });
    expect(ok.status).toBe(202);
  });

  it("answers 400 for an unknown provider and 409 for paused connectors", async () => {
    const { client, onboarding } = await createOnboardedOwner();
    await settleOnboardingSync(onboarding.connectorId);
    await env.DB.prepare("UPDATE connector SET config = ? WHERE id = ?")
      .bind(JSON.stringify({ provider: "acme", revision: 0 }), onboarding.connectorId)
      .run();
    const unknown = await client.fetch(`/v1/admin/connectors/${onboarding.connectorId}/sync`, { method: "POST" });
    expect(unknown.status).toBe(400);
    const { runs } = await client.json<SyncRunsResponse>(`/v1/admin/connectors/${onboarding.connectorId}/runs`);
    expect(runs[0]).toMatchObject({ status: "failed", error: "Provider not configured" });

    await env.DB.prepare("UPDATE connector SET status = 'paused' WHERE id = ?").bind(onboarding.connectorId).run();
    const paused = await client.fetch(`/v1/admin/connectors/${onboarding.connectorId}/sync`, { method: "POST" });
    expect(paused.status).toBe(409);
  });
});
