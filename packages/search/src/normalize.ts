/**
 * Text normalization shared by the browser (local search) and the Worker
 * (FTS5 indexing) so both rank results the same way.
 */

// Common ways sellers write units and fractions, mapped to one canonical token.
const UNIT_ALIASES: ReadonlyArray<[RegExp, string]> = [
  [/\b1\/2\s*(?:"|''|pulg(?:adas?)?\.?|in)?/g, " media_pulgada "],
  [/\bmedia\s+pulgada\b/g, " media_pulgada "],
  [/\b3\/4\s*(?:"|''|pulg(?:adas?)?\.?|in)?/g, " tres_cuartos_pulgada "],
  [/\btres\s+cuartos\b/g, " tres_cuartos_pulgada "],
  [/\b(\d+(?:[.,]\d+)?)\s*(?:mts?|metros?)\b/g, " $1m "],
  [/\b(\d+(?:[.,]\d+)?)\s*(?:kgs?|kilos?|kilogramos?)\b/g, " $1kg "],
  [/\b(\d+(?:[.,]\d+)?)\s*(?:lts?|litros?)\b/g, " $1l "],
  [/\b(\d+(?:[.,]\d+)?)\s*(?:mm|milimetros?)\b/g, " $1mm "],
];

export function normalizeText(input: string): string {
  let text = input
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
  for (const [pattern, replacement] of UNIT_ALIASES) {
    text = text.replace(pattern, replacement);
  }
  return text
    .replace(/(\d),(\d)/g, "$1.$2")
    .replace(/[^\p{L}\p{N}._]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenize(input: string): string[] {
  const normalized = normalizeText(input);
  return normalized === "" ? [] : normalized.split(" ");
}

export interface SearchableProduct {
  name: string;
  sku?: string | null;
  barcode?: string | null;
  alias?: string | null;
  brand?: string | null;
  category?: string | null;
}

/** Builds the single normalized string indexed for a product. */
export function buildSearchText(product: SearchableProduct): string {
  return normalizeText(
    [product.name, product.brand, product.category, product.sku, product.barcode, product.alias]
      .filter(Boolean)
      .join(" "),
  );
}
