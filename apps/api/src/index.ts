import { app } from "./app";
import { handleIngestBatch } from "./queues/ingest";
import { runScheduledSyncs } from "./services/connectors";
import type { Bindings, IngestMessage } from "./types";

// Compile-time check that `Bindings` matches the wrangler-generated `Env`.
export type _BindingsMatchWrangler =
  Env extends Omit<Bindings, "BETTER_AUTH_SECRET" | "ERP_SERVICE_SECRET"> ? true : never;
const _bindingsMatchWrangler: _BindingsMatchWrangler = true;
void _bindingsMatchWrangler;

export { ErpService } from "./entrypoints/erp";

export default {
  fetch: app.fetch,

  async queue(batch: MessageBatch<IngestMessage>, env: Bindings) {
    await handleIngestBatch(batch, env);
  },

  async scheduled(controller: ScheduledController, env: Bindings) {
    const started = await runScheduledSyncs(env, controller.scheduledTime);
    console.log(`Cron ${controller.cron}: started ${started} connector sync(s)`);
  },
} satisfies ExportedHandler<Bindings, IngestMessage>;
