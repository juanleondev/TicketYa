import { mockCatalogProvider } from "./mock";
import { susiiCatalogProvider } from "./susii-provider";
import { type CatalogProvider, ProviderNotConfiguredError } from "./types";

export { type CatalogProvider, ProviderNotConfiguredError, type SourceEnv, SourceError } from "./types";

const providers: Record<string, CatalogProvider> = {
  mock: mockCatalogProvider,
  susii: susiiCatalogProvider,
};

/** Adapter for `connector.config.provider`; throws "Provider not configured" for unknown ones. */
export function getCatalogProvider(name: string): CatalogProvider {
  const provider = providers[name];
  if (!provider) throw new ProviderNotConfiguredError();
  return provider;
}
