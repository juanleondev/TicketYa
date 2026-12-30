// Apart, because sales documents and despatch guides use it and also refer to each other.

/** What happens to a document at SUNAT: "States of a document" in docs/erp/einvoicing.md. */
export const SALES_DOCUMENT_STATUSES = [
  "pending",
  "sending",
  "processing",
  "unknown",
  "needs_fix",
  "conflict",
  "accepted",
  "rejected",
  "expired",
  "cancelled",
  "superseded",
  "voided",
] as const;
export type SalesDocumentStatus = (typeof SALES_DOCUMENT_STATUSES)[number];

/** Those that still need something from the sending or from a person. */
export const UNRESOLVED_STATUSES = [
  "pending",
  "sending",
  "processing",
  "unknown",
  "needs_fix",
  "conflict",
] as const satisfies readonly SalesDocumentStatus[];
