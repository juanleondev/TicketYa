import { app } from "./app";
import { openDb } from "./lib/db";
import { createRateSource } from "./lib/rate-source";
import { loadExchangeRate } from "./services/exchange-rates";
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

export { ErpCatalog } from "./entrypoints/catalog";

export default {
  fetch: app.fetch,
  async scheduled(_controller, env) {
    const { db, close } = openDb(env);
    try {
      await loadExchangeRate(db, createRateSource(env));
    } finally {
      await close();
    }
  },
} satisfies ExportedHandler<Bindings>;
