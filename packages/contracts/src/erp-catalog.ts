import type { CatalogChangesRequest, CatalogLookupRequest } from "./catalog";
import type { PrintDocumentAnswer, PrintDocumentRequest } from "./document-print";
import type { Message } from "./message";

/**
 * What the TicketYa API calls on the ERP API: the `ErpCatalog` entrypoint, reachable only through the
 * service binding. `secret` is `ERP_SERVICE_SECRET`, as in `ErpService`. A wrong secret throws.
 */
export interface ErpCatalog {
  changes(secret: string, request: CatalogChangesRequest): Promise<Message<"catalog.changes">>;
  /** Price and stock at this moment. */
  lookup(secret: string, request: CatalogLookupRequest): Promise<Message<"catalog.lookup">>;
  /** The boleta or factura of a register sale. When it is ready, the ERP saves that the customer got it. */
  printDocument(secret: string, request: PrintDocumentRequest): Promise<PrintDocumentAnswer>;
}
