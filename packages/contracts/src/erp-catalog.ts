import type { CatalogChangesRequest, CatalogLookupRequest } from "./catalog";
import type { CustomerNameAnswer, CustomerNameRequest } from "./customer-name";
import type { PrintDocumentAnswer, PrintDocumentRequest, ShareDocumentAnswer } from "./document-print";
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
  /**
   * The same, only to look at it: it saves nothing. A method and not a field of the request, because an ERP that did not
   * know the field would count the document as given.
   */
  previewDocument(secret: string, request: PrintDocumentRequest): Promise<PrintDocumentAnswer>;
  /** A link for the customer. When it is ready, the ERP saves that they got the document. */
  shareDocument(secret: string, request: PrintDocumentRequest): Promise<ShareDocumentAnswer>;
  /** Saves nothing. */
  customerName(secret: string, request: CustomerNameRequest): Promise<CustomerNameAnswer>;
}
