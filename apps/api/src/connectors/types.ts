import type { ProductInput, RestApiConnectorConfig } from "@ticketya/shared";

/** Server-side catalog source of a `rest_api` connector (one adapter per external API). */
export interface CatalogProvider {
  /** Full snapshot of the catalog; the sync enqueues it as a `full` run. */
  fetchProducts(config: RestApiConnectorConfig): Promise<ProductInput[]>;
}

export class ProviderNotConfiguredError extends Error {
  constructor() {
    super("Provider not configured");
    this.name = "ProviderNotConfiguredError";
  }
}
