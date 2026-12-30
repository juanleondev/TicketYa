import { app } from "./app";
import { openDb } from "./lib/db";
import { createRateSource } from "./lib/rate-source";
import { loadExchangeRate } from "./services/exchange-rates";
import { checkStock } from "./services/stock-reads";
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
  async scheduled({ scheduledTime }, env) {
    const { db, close } = openDb(env);
    try {
      const jobs = [loadExchangeRate(db, createRateSource(env))];
      // Once a day, in the run of 12:00 in Lima.
      if (new Date(scheduledTime).getUTCHours() === 17) jobs.push(checkStock(db));
      // One that fails does not stop the other. The first error marks the run as failed.
      const failed = (await Promise.allSettled(jobs)).filter((result) => result.status === "rejected");
      for (const { reason } of failed.slice(1)) console.error(reason);
      if (failed[0]) throw failed[0].reason;
    } finally {
      await close();
    }
  },
} satisfies ExportedHandler<Bindings>;
