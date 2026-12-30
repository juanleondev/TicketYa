import { erpCatalogProvider } from "./erp-provider";
import { mockCatalogProvider } from "./mock";
import { susiiCatalogProvider } from "./susii-provider";
import { type CatalogProvider, ProviderNotConfiguredError } from "./types";

export { type CatalogProvider, ProviderNotConfiguredError, type SourceEnv, SourceError } from "./types";

/** `connector.config.provider` of the catalog that comes from the ERP. */
export const ERP_PROVIDER = "erp";

const providers: Record<string, CatalogProvider> = {
  mock: mockCatalogProvider,
  susii: susiiCatalogProvider,
  [ERP_PROVIDER]: erpCatalogProvider,
};

/** Adapter for `connector.config.provider`; throws "Provider not configured" for unknown ones. */
export function getCatalogProvider(name: string): CatalogProvider {
  const provider = providers[name];
  if (!provider) throw new ProviderNotConfiguredError();
  return provider;
}
