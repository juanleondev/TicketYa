import type { RestApiConnectorConfig } from "@ticketya/shared";
import { decryptSecret } from "../lib/secret-box";
import { fetchSusiiRows, mapSusiiRows, type SusiiAccount, type SusiiMapping } from "./susii";
import { type CatalogProvider, type ProviderContext, ProviderNotConfiguredError, SourceError } from "./types";

/** Credentials and field mapping stored in the connector, with the token decrypted. */
export async function openSusiiConfig(
  config: RestApiConnectorConfig,
  { env, tenantId }: ProviderContext,
): Promise<{ account: SusiiAccount; mapping: SusiiMapping }> {
  const { susii } = config;
  if (!susii || !env.BETTER_AUTH_SECRET) throw new ProviderNotConfiguredError();
  const token = await decryptSecret(env.BETTER_AUTH_SECRET, tenantId, susii.token);
  if (token === null) throw new SourceError("Vuelve a ingresar el token de Susii.", { unauthorized: true });
  return {
    account: { businessId: susii.businessId, token, authScheme: susii.authScheme },
    mapping: { priceField: susii.priceField, stockField: susii.stockField, usdRate: susii.usdRate ?? null },
  };
}

export const susiiCatalogProvider: CatalogProvider = {
  async fetchProducts(config, context) {
    const { account, mapping } = await openSusiiConfig(config, context);
    const rows = await fetchSusiiRows(context.env.SUSII_API_URL, account);
    const products = mapSusiiRows(rows, mapping);
    // A renamed price field would otherwise read as "every product was deleted".
    if (rows.length > 0 && products.length === 0) {
      throw new SourceError("Ningún producto de Susii tiene el precio esperado. Revisa la configuración del conector.");
    }
    if (products.length < rows.length) console.warn(`Susii: ${rows.length - products.length} products skipped`);
    return products.map((product) => product.input);
  },
};
