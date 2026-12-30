import type { CatalogChangesRequest } from "./catalog";
import type { Message } from "./message";

/**
 * What the TicketYa API calls on the ERP API: the `ErpCatalog` entrypoint, reachable only through the
 * service binding. `secret` is `ERP_SERVICE_SECRET`, as in `ErpService`. A wrong secret throws.
 */
export interface ErpCatalog {
  changes(secret: string, request: CatalogChangesRequest): Promise<Message<"catalog.changes">>;
}
