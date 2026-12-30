import { createDb, type Database, schema } from "@ticketya/db";
import { and, eq, gt, ne, or, sql } from "drizzle-orm";
import { restoreProducts, softDeleteMissingProducts, upsertProducts } from "../services/catalog";
import { markRunFailed } from "../services/connectors";
import { embedPendingProducts, removeProductVectors } from "../services/semantic";
import type { Bindings, IngestMessage } from "../types";

const { connector, syncRun, syncRunBatch } = schema;

export async function handleIngestBatch(batch: MessageBatch<IngestMessage>, env: Bindings) {
  const db = createDb(env.DB);
  for (const message of batch.messages) {
    const { tenantId, connectorId, batch: ingest } = message.body;
    try {
      await processIngestMessage(env, db, message.body);
      message.ack();
    } catch (error) {
      console.error("Ingest batch failed", { connectorId, runId: ingest.runId, error });
      // A failed run is never finalized, so a partial snapshot cannot delete products.
      await markRunFailed(db, tenantId, ingest.runId, error).catch(() => {});
      message.retry();
    }
  }
}

export async function processIngestMessage(env: Bindings, db: Database, message: IngestMessage): Promise<void> {
  const { tenantId, connectorId, batch } = message;

  // Agent runs have no `sync_run` until their first batch arrives.
  await db
    .insert(syncRun)
    .values({ id: batch.runId, tenantId, connectorId, mode: batch.mode })
    .onConflictDoNothing({ target: syncRun.id });

  // Another source replaced this one after the batch was queued: its products must not come back.
  if (await isPaused(db, tenantId, connectorId)) {
    await markRunFailed(db, tenantId, batch.runId, "El conector se pausó antes de terminar.");
    return;
  }
  if (message.restore) return restoreSource(env, db, message);

  const seen = await db.query.syncRunBatch.findFirst({
    where: and(
      eq(syncRunBatch.tenantId, tenantId),
      eq(syncRunBatch.runId, batch.runId),
      eq(syncRunBatch.batchIndex, batch.index),
    ),
    columns: { batchIndex: true },
  });
  // A batch delivered twice (at-least-once queues, agent retries) is processed and counted once.
  if (!seen) {
    const upserted = await upsertProducts(db, tenantId, connectorId, batch.runId, batch.products);
    const runBatches = and(eq(syncRunBatch.tenantId, tenantId), eq(syncRunBatch.runId, batch.runId));
    await db.batch([
      db
        .insert(syncRunBatch)
        .values({ tenantId, runId: batch.runId, batchIndex: batch.index, received: batch.products.length, upserted })
        .onConflictDoNothing(),
      // Counters are derived from the recorded batches, so a concurrent duplicate cannot double them.
      db
        .update(syncRun)
        .set({
          received: sql`(select coalesce(sum(${syncRunBatch.received}), 0) from ${syncRunBatch} where ${runBatches})`,
          upserted: sql`(select coalesce(sum(${syncRunBatch.upserted}), 0) from ${syncRunBatch} where ${runBatches})`,
          batches: sql`(select count(*) from ${syncRunBatch} where ${runBatches})`,
          ...(batch.totalBatches === undefined ? {} : { expectedBatches: batch.totalBatches }),
        })
        .where(and(eq(syncRun.tenantId, tenantId), eq(syncRun.id, batch.runId))),
    ]);

    try {
      await embedPendingProducts(env, db, tenantId, Math.max(100, batch.products.length));
    } catch (error) {
      // Best effort: products stay `pending` and are embedded after a later ingest.
      console.error("Embedding pending products failed", { tenantId, error });
    }
  }

  // Queues do not preserve order: a run is complete once all of its batches
  // were processed, which the final batch alone does not prove.
  const run = await db.query.syncRun.findFirst({
    where: and(eq(syncRun.tenantId, tenantId), eq(syncRun.id, batch.runId)),
    columns: { batches: true, expectedBatches: true },
  });
  if (run?.expectedBatches != null && run.batches >= run.expectedBatches) await finalizeRun(env, db, message);
}

async function isPaused(db: Database, tenantId: string, connectorId: string): Promise<boolean> {
  const row = await db.query.connector.findFirst({
    where: and(eq(connector.tenantId, tenantId), eq(connector.id, connectorId)),
    columns: { status: true },
  });
  return row?.status === "paused";
}

/**
 * Soft-deletes the products of the sources that were replaced. Only now that the new one is complete:
 * registers always have something to sell. Every full run does it, so a failure is repaired by the next.
 */
async function removeReplacedProducts(env: Bindings, db: Database, tenantId: string, runId: string): Promise<number> {
  const paused = await db
    .select({ id: connector.id })
    .from(connector)
    .where(and(eq(connector.tenantId, tenantId), eq(connector.status, "paused")));
  let removed = 0;
  for (const { id } of paused) {
    const deleted = await softDeleteMissingProducts(db, tenantId, id, runId);
    await removeProductVectors(env, deleted);
    removed += deleted.length;
  }
  return removed;
}

/**
 * The owner went back to an agent. Nobody can ask an agent for a full copy, and until its nightly one it only
 * sends what changes, so its products return from what was kept. If there is nothing to return to, the replaced
 * ones stay until its first full copy. A retry finishes what an attempt left halfway.
 */
async function restoreSource(env: Bindings, db: Database, { tenantId, connectorId, batch }: IngestMessage) {
  const restored = await restoreProducts(db, tenantId, connectorId);
  const deleted = restored === null ? 0 : await removeReplacedProducts(env, db, tenantId, batch.runId);
  await db
    .update(syncRun)
    .set({ status: "succeeded", upserted: restored ?? 0, deleted, error: null, finishedAt: new Date() })
    .where(and(eq(syncRun.tenantId, tenantId), eq(syncRun.id, batch.runId)));
  await embedPendingProducts(env, db, tenantId, Math.max(100, restored ?? 0)).catch((error) =>
    console.error("Embedding pending products failed", { tenantId, error }),
  );
}

async function finalizeRun(env: Bindings, db: Database, { tenantId, connectorId, batch, sync }: IngestMessage) {
  const run = await db.query.syncRun.findFirst({
    where: and(eq(syncRun.tenantId, tenantId), eq(syncRun.id, batch.runId)),
    columns: { status: true, startedAt: true },
  });
  // Already finalized, failed, or a run id that belongs to another tenant.
  if (run?.status !== "running") return;

  // Only the connector's latest run may delete: an older run that finishes
  // late would soft-delete the products the newer run already upserted.
  const newer = await db.query.syncRun.findFirst({
    where: and(
      eq(syncRun.tenantId, tenantId),
      eq(syncRun.connectorId, connectorId),
      ne(syncRun.id, batch.runId),
      or(gt(syncRun.startedAt, run.startedAt), and(eq(syncRun.startedAt, run.startedAt), gt(syncRun.id, batch.runId))),
    ),
    columns: { id: true },
  });

  let deleted: string[] = [];
  if (batch.mode === "full" && !newer) {
    deleted = await softDeleteMissingProducts(db, tenantId, connectorId, batch.runId);
    await removeProductVectors(env, deleted);
    await removeReplacedProducts(env, db, tenantId, batch.runId);
  }

  const now = new Date();
  await db.batch([
    db
      .update(syncRun)
      .set({ status: "succeeded", deleted: deleted.length, finishedAt: now })
      .where(and(eq(syncRun.tenantId, tenantId), eq(syncRun.id, batch.runId), eq(syncRun.status, "running"))),
    db
      .update(connector)
      .set({ lastSyncAt: now })
      .where(
        and(
          eq(connector.tenantId, tenantId),
          eq(connector.id, connectorId),
          // The other incremental runs of a REST connector only refresh what a live search
          // returned: counting them would postpone the scheduled full sync.
          batch.mode === "full" || sync ? undefined : eq(connector.type, "sqlserver_agent"),
        ),
      ),
  ]);
}
