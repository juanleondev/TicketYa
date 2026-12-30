import type { ProductInput, RestApiConnectorConfig } from "@ticketya/shared";
import type { Bindings } from "../types";

export interface ProviderContext {
  env: SourceEnv;
  /** Tenant that owns the connector; its credentials are encrypted for it. */
  tenantId: string;
}

export type SourceEnv = Partial<
  Pick<Bindings, "BETTER_AUTH_SECRET" | "SUSII_API_URL" | "ERP_CATALOG" | "ERP_SERVICE_SECRET">
>;

/** Server-side catalog source of a `rest_api` connector (one adapter per external API). */
export interface CatalogProvider {
  /** Full snapshot of the catalog; the sync enqueues it as a `full` run. */
  fetchProducts(config: RestApiConnectorConfig, context: ProviderContext): Promise<ProductInput[]>;
  /**
   * Only what changed after `cursor`, for sources that know it; everything when it is null. The new
   * cursor is saved in the connector for the next time.
   */
  fetchChanges?(
    config: RestApiConnectorConfig,
    context: ProviderContext,
    cursor: string | null,
  ): Promise<{ products: ProductInput[]; cursor: string }>;
}

export class ProviderNotConfiguredError extends Error {
  constructor() {
    super("Provider not configured");
    this.name = "ProviderNotConfiguredError";
  }
}

/** The external system failed. The message is in Spanish: admins see it in the panel. */
export class SourceError extends Error {
  readonly unauthorized: boolean;

  constructor(message: string, options: { cause?: unknown; unauthorized?: boolean } = {}) {
    super(message, { cause: options.cause });
    this.name = "SourceError";
    this.unauthorized = options.unauthorized ?? false;
  }
}
