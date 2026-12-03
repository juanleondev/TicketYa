import { normalizeText, tokenize } from "@ticketya/search";
import type { LocalProduct } from "./local-db";

/**
 * Naive local search used until the Orama index lands: exact barcode/SKU
 * first, then products whose search text contains every query token.
 */
export function searchProducts(products: LocalProduct[], query: string, limit = 30): LocalProduct[] {
  const normalized = normalizeText(query);
  if (normalized === "") return [];
  const tokens = tokenize(query);
  const exact = products.filter((p) => p.barcode === query.trim() || p.sku?.toLowerCase() === normalized);
  const partial = products.filter(
    (p) => !exact.includes(p) && p.active && !p.deleted && tokens.every((t) => p.searchText.includes(t)),
  );
  return [...exact, ...partial].slice(0, limit);
}
