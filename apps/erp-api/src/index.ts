import { app } from "./app";
import type { Bindings } from "./types";

// Compile-time check that `Bindings` matches the wrangler-generated `Env`.
export type _BindingsMatchWrangler = Env extends Omit<
  Bindings,
  "ERP_DEV_SESSIONS" | "ERP_SERVICE_SECRET" | "TICKETYA"
> & { TICKETYA: unknown }
  ? true
  : never;
const _bindingsMatchWrangler: _BindingsMatchWrangler = true;
void _bindingsMatchWrangler;

export default { fetch: app.fetch } satisfies ExportedHandler<Bindings>;
