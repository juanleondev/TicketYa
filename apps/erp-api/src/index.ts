import { app } from "./app";
import { openDb } from "./lib/db";
import { describeError } from "./lib/errors";
import { createRateSource } from "./lib/rate-source";
import { enqueueSends, type SendJob } from "./lib/send-queue";
import { loadExchangeRate } from "./services/exchange-rates";
import { dispatchDocument, findOverdue } from "./services/sunat-sending";
import type { Bindings } from "./types";

// Compile-time check that `Bindings` matches the wrangler-generated `Env`.
export type _BindingsMatchWrangler = Env extends Omit<
  Bindings,
  | "ERP_DEV_SESSIONS"
  | "ERP_LOOKUP_TOKEN"
  | "ERP_SECRETS_KEY"
  | "ERP_SERVICE_SECRET"
  | "ERP_SUNAT_PRODUCTION"
  | "TICKETYA"
> & { TICKETYA: unknown }
  ? true
  : never;
const _bindingsMatchWrangler: _BindingsMatchWrangler = true;
void _bindingsMatchWrangler;

export default {
  fetch: app.fetch,
  async scheduled(_controller, env) {
    const { db, close } = openDb(env);
    try {
      // One that fails must not stop the other.
      const results = await Promise.allSettled([
        loadExchangeRate(db, createRateSource(env)),
        findOverdue(db).then((jobs) => enqueueSends(env, jobs)),
      ]);
      const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
      if (errors.length > 0) throw errors.length === 1 ? errors[0] : new AggregateError(errors);
    } finally {
      await close();
    }
  },
  /** One document per message. Postgres knows its state: a message only says to look at it. */
  async queue(batch, env) {
    const { db, close } = openDb(env);
    try {
      for (const message of batch.messages) {
        try {
          const at = await dispatchDocument(db, env, message.body, { redelivered: message.attempts > 1 });
          if (at) await enqueueSends(env, [message.body], at);
          message.ack();
        } catch (error) {
          console.error(`Document ${message.body.documentId} could not be sent: ${describeError(error)}`);
          message.retry({ delaySeconds: 60 });
        }
      }
    } finally {
      await close();
    }
  },
} satisfies ExportedHandler<Bindings, SendJob>;
