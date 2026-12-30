/** Why stock moved. The first ones only go in, the next ones only go out, and the last ones may do both. */
export const STOCK_REASONS = [
  "purchase",
  "sale_return",
  "transfer_in",
  "sale",
  "purchase_return",
  "transfer_out",
  "adjustment",
  "count",
] as const;
export type StockReason = (typeof STOCK_REASONS)[number];

/** What moves stock, usually named like its table. An area that adds one adds it here. */
export const STOCK_SOURCES = [
  "purchase",
  "supplier_credit_note",
  "sales_document",
  "credit_note",
  "despatch_guide",
  "sale_note",
  "transfer",
  "adjustment",
  "stock_count",
] as const;
export type StockSourceType = (typeof STOCK_SOURCES)[number];
