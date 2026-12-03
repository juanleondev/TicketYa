import { app } from "./app";
import { handleIngestBatch } from "./queues/ingest";
import type { Bindings, IngestMessage } from "./types";

// Compile-time check that `Bindings` matches the wrangler-generated `Env`.
export type _BindingsMatchWrangler = Env extends Omit<Bindings, "BETTER_AUTH_SECRET"> ? true : never;
const _bindingsMatchWrangler: _BindingsMatchWrangler = true;
void _bindingsMatchWrangler;

export default {
  fetch: app.fetch,

  async queue(batch: MessageBatch<IngestMessage>, env: Bindings) {
    await handleIngestBatch(batch, env);
  },

  async scheduled(controller: ScheduledController, _env: Bindings) {
    // TODO: poll REST API connectors and enqueue their changes into INGEST_QUEUE.
    console.log(`Cron ${controller.cron} fired`);
  },
} satisfies ExportedHandler<Bindings, IngestMessage>;
