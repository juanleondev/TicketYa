import type { Bindings } from "../types";
import { FakeProvider, type FakeStore } from "./fake";
import type { EInvoicingProvider } from "./provider";
import { type SunatAccount, type SunatEndpoints, SunatProvider } from "./sunat/provider";

const TEST: SunatEndpoints = {
  bill: "https://e-beta.sunat.gob.pe/ol-ti-itcpfegem-beta/billService",
  consult: null,
};
const PRODUCTION: SunatEndpoints = {
  bill: "https://e-factura.sunat.gob.pe/ol-ti-itcpfegem/billService",
  consult: "https://e-factura.sunat.gob.pe/ol-it-wsconscpegem/billConsultService",
};

/**
 * The one place that chooses where documents go, and the only one that knows the real SUNAT. That one
 * needs two things that no other Worker has together: `ERP_ENV` "production" and the secret
 * ERP_SUNAT_PRODUCTION, because the tests run the production configuration too.
 *
 * `account` is not needed for the fake. Null: this Worker must not send anything. It never falls back to the fake, which would show as
 * accepted what SUNAT never saw.
 */
export function createProvider(
  env: Pick<Bindings, "ERP_ENV" | "ERP_SUNAT_PRODUCTION">,
  account: SunatAccount | null,
  fakeStore: FakeStore,
): EInvoicingProvider | null {
  if (env.ERP_ENV === "development" || env.ERP_ENV === "preview") return new FakeProvider(fakeStore);
  if (!account) return null;
  switch (env.ERP_ENV) {
    case "staging": {
      // SUNAT's public test login: the company's own never leaves for a test.
      const login = { ruc: account.login.ruc, user: "MODDATOS", password: "moddatos" };
      return new SunatProvider({ ...account, login }, TEST);
    }
    case "production":
      return env.ERP_SUNAT_PRODUCTION === "on" ? new SunatProvider(account, PRODUCTION) : null;
    default:
      return null;
  }
}
