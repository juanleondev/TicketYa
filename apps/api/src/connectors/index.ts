import { mockCatalogProvider } from "./mock";
import { type CatalogProvider, ProviderNotConfiguredError } from "./types";

export { type CatalogProvider, ProviderNotConfiguredError } from "./types";

const providers: Record<string, CatalogProvider> = {
  mock: mockCatalogProvider,
};

/** Adapter for `connector.config.provider`; throws "Provider not configured" for unknown ones. */
export function getCatalogProvider(name: string): CatalogProvider {
  const provider = providers[name];
  if (!provider) throw new ProviderNotConfiguredError();
  return provider;
}
