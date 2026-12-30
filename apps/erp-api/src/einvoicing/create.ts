import type { Bindings } from "../types";
import { FakeProvider, type FakeStore } from "./fake";
import { FakeGuideProvider } from "./fake-guide";
import type { GuideProvider } from "./guide";
import type { EInvoicingProvider } from "./provider";
import { type GuideAccount, SunatGuideProvider } from "./sunat/guide-provider";
import type { GuideEndpoints } from "./sunat/guide-rest";
import { type SunatAccount, type SunatEndpoints, SunatProvider } from "./sunat/provider";

const TEST: SunatEndpoints = {
  bill: "https://e-beta.sunat.gob.pe/ol-ti-itcpfegem-beta/billService",
  consult: null,
};
const PRODUCTION: SunatEndpoints = {
  bill: "https://e-factura.sunat.gob.pe/ol-ti-itcpfegem/billService",
  consult: "https://e-factura.sunat.gob.pe/ol-it-wsconscpegem/billConsultService",
};
/** SUNAT has no other service of guides: nothing was found to test them with. */
const GUIDES: GuideEndpoints = {
  login: "https://api-seguridad.sunat.gob.pe/v1/clientessol/",
  guides: "https://api-cpe.sunat.gob.pe/v1/contribuyente/gem/comprobantes/",
  scope: "https://api-cpe.sunat.gob.pe",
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

/**
 * The same for guides, with a switch of their own: ERP_SUNAT_PRODUCTION does not let them out. In staging
 * it is null, because the only service there is is the real one.
 */
export function createGuideProvider(
  env: Pick<Bindings, "ERP_ENV" | "ERP_SUNAT_GUIDES_PRODUCTION">,
  account: GuideAccount | null,
  fakeStore: FakeStore,
): GuideProvider | null {
  if (env.ERP_ENV === "development" || env.ERP_ENV === "preview") return new FakeGuideProvider(fakeStore);
  if (!account || env.ERP_ENV !== "production" || env.ERP_SUNAT_GUIDES_PRODUCTION !== "on") return null;
  return new SunatGuideProvider(account, GUIDES);
}
