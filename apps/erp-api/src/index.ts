import { app } from "./app";
import { openDb } from "./lib/db";
import { describeError } from "./lib/errors";
import { createRateSource } from "./lib/rate-source";
import { enqueueSends, type SendJob } from "./lib/send-queue";
import { handleSales, isSalesQueue } from "./queues/sales";
import { loadExchangeRate } from "./services/exchange-rates";
import { issueRequestedDocuments } from "./services/register-sale-documents";
import { followDocuments, tryFollow } from "./services/register-sale-follow";
import { reportAllSales, reportSales } from "./services/register-sale-reports";
import { settleWaitingSales } from "./services/register-sales";
import { checkStock } from "./services/stock-reads";
import { recordAlerts } from "./services/sunat-alerts";
import { dispatchJob, findOverdue } from "./services/sunat-sending";
import type { Bindings } from "./types";

// Compile-time check that `Bindings` matches the wrangler-generated `Env`.
export type _BindingsMatchWrangler = Env extends Omit<
  Bindings,
  | "ERP_DEV_SESSIONS"
  | "ERP_LOOKUP_TOKEN"
  | "ERP_SECRETS_KEY"
  | "ERP_SERVICE_SECRET"
  | "ERP_SUNAT_GUIDES_PRODUCTION"
  | "ERP_SUNAT_PRODUCTION"
  | "TICKETYA"
> & { TICKETYA: unknown }
  ? true
  : never;
const _bindingsMatchWrangler: _BindingsMatchWrangler = true;
void _bindingsMatchWrangler;

export { ErpCatalog } from "./entrypoints/catalog";

export default {
  fetch: app.fetch,
  async scheduled({ scheduledTime }, env) {
    const { db, close } = openDb(env);
    try {
      const jobs = [
        loadExchangeRate(db, createRateSource(env)),
        recordAlerts(db, new Date(scheduledTime)),
        findOverdue(db).then((overdue) => enqueueSends(env, overdue)),
        // In this order, but the documents of the others are not stopped by a sale that cannot take its stock.
        settleWaitingSales(db).finally(async () => enqueueSends(env, await issueRequestedDocuments(db))),
        followDocuments(db).then((notes) => enqueueSends(env, notes)),
      ];
      // Once a day, in the run of 12:00 in Lima.
      if (new Date(scheduledTime).getUTCHours() === 17) jobs.push(checkStock(db));
      // One that fails does not stop the others. The first error marks the run as failed.
      const results = await Promise.allSettled(jobs);
      // Last, with what the others changed.
      results.push(...(await Promise.allSettled([reportAllSales(db, env)])));
      const failed = results.filter((result) => result.status === "rejected");
      for (const { reason } of failed.slice(1)) console.error(reason);
      if (failed[0]) throw failed[0].reason;
    } finally {
      await close();
    }
  },
  async queue(batch, env) {
    if (isSalesQueue(batch.queue)) await handleSales(batch, env);
    else await handleSends(batch as MessageBatch<SendJob>, env);
  },
} satisfies ExportedHandler<Bindings, unknown>;

/** One document, or void, per message. Postgres knows its state: a message only says to look at it. */
async function handleSends(batch: MessageBatch<SendJob>, env: Bindings): Promise<void> {
  const { db, close } = openDb(env);
  try {
    for (const message of batch.messages) {
      try {
        const at = await dispatchJob(db, env, message.body, { redelivered: message.attempts > 1 });
        if (at) await enqueueSends(env, [message.body], at);
        message.ack();
      } catch (error) {
        console.error(`${JSON.stringify(message.body)} could not be sent: ${describeError(error)}`);
        message.retry({ delaySeconds: 60 });
      }
    }
    // What SUNAT answered may be about a sale of a register. TicketYa hears the result.
    for (const tenantId of new Set(batch.messages.map(({ body }) => body.tenantId))) {
      await tryFollow(db, env, tenantId);
      await reportSales(db, env, tenantId);
    }
  } finally {
    await close();
  }
}
