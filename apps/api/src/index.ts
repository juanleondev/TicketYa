import { app } from "./app";
import { handleIngestBatch } from "./queues/ingest";
import { handleSalesDeadLetters, isSalesDeadLetterQueue } from "./queues/sales-dlq";
import { retryRestores, runScheduledSyncs } from "./services/connectors";
import { deliverAllSales } from "./services/erp-delivery";
import type { Bindings, IngestMessage } from "./types";

// Compile-time check that `Bindings` matches the wrangler-generated `Env`.
export type _BindingsMatchWrangler =
  Env extends Omit<Bindings, "BETTER_AUTH_SECRET" | "ERP_SERVICE_SECRET"> ? true : never;
const _bindingsMatchWrangler: _BindingsMatchWrangler = true;
void _bindingsMatchWrangler;

export { ErpService } from "./entrypoints/erp";

export default {
  fetch: app.fetch,

  async queue(batch: MessageBatch<unknown>, env: Bindings) {
    if (isSalesDeadLetterQueue(batch.queue)) await handleSalesDeadLetters(batch, env);
    else await handleIngestBatch(batch as MessageBatch<IngestMessage>, env);
  },

  async scheduled(controller: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    // On its own: a catalog sync that fails must not hold back the sales, nor the reverse.
    ctx.waitUntil(deliverAllSales(env));
    ctx.waitUntil(retryRestores(env, controller.scheduledTime));
    const started = await runScheduledSyncs(env, controller.scheduledTime);
    console.log(`Cron ${controller.cron}: started ${started} connector sync(s)`);
  },
} satisfies ExportedHandler<Bindings, unknown>;
