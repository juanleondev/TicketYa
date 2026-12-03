import { createDb } from "@ticketya/db";
import { upsertProducts } from "../services/catalog";
import type { Bindings, IngestMessage } from "../types";

export async function handleIngestBatch(batch: MessageBatch<IngestMessage>, env: Bindings) {
  const db = createDb(env.DB);
  for (const message of batch.messages) {
    const { tenantId, connectorId, batch: ingest } = message.body;
    try {
      await upsertProducts(db, tenantId, connectorId, ingest.runId, ingest.products);
      // TODO: when `ingest.mode === "full" && ingest.final`, soft-delete products
      // whose lastSeenRunId differs from runId, and enqueue embedding jobs.
      message.ack();
    } catch (error) {
      console.error("Ingest batch failed", { connectorId, runId: ingest.runId, error });
      message.retry();
    }
  }
}
