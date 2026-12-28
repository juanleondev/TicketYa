import { expandQuery, normalizeText, type SynonymGroups, tokenize } from "@ticketya/search";
import type { Product } from "@ticketya/shared";
import MiniSearch, { type Query } from "minisearch";

/** How a product matched: exact barcode/SKU, local full-text, or online semantic suggestion. */
export type SearchMatch = "exact" | "text" | "semantic";

export interface SearchHit {
  product: Product;
  match: SearchMatch;
  /** Set when the price comes from the store's own system right now; `stock` is null if unknown. */
  live?: { stock: number | null };
  /** Similar product of the copy, shown because the source has nothing with that text. */
  similar?: boolean;
}

type IndexedProduct = Pick<Product, "id" | "name"> & {
  brand: string;
  category: string;
  sku: string;
  barcode: string;
  alias: string;
};

const SEARCH_FIELDS = ["name", "brand", "category", "sku", "barcode", "alias"] as const;

/** Products that can be sold: inactive and deleted rows stay in Dexie but never show up. */
export function isSellable(product: Product): boolean {
  return product.active && !product.deleted;
}

/** Scanner and SKU input: compared without case, accents or punctuation differences. */
export function codeKey(code: string): string {
  return normalizeText(code).replace(/\s+/g, "");
}

/**
 * Local catalog search over the Dexie cache (works offline). MiniSearch with
 * the same normalization as the server (`@ticketya/search`), prefix and fuzzy
 * (0.2) matching, tenant synonyms OR-ed within a query token and tokens
 * AND-ed. An exact barcode or SKU match always comes first.
 */
export class ProductSearchIndex {
  readonly #products = new Map<string, Product>();
  readonly #byCode = new Map<string, Product>();
  readonly #index: MiniSearch<IndexedProduct>;

  constructor(products: Iterable<Product>) {
    this.#index = new MiniSearch<IndexedProduct>({
      idField: "id",
      fields: [...SEARCH_FIELDS],
      storeFields: [],
      // Text is normalized by the shared tokenizer, so terms need no extra processing.
      tokenize: (text) => tokenize(text),
      processTerm: (term) => term || null,
      searchOptions: {
        prefix: true,
        fuzzy: 0.2,
        combineWith: "AND",
        boost: { name: 3, sku: 2, barcode: 2, alias: 2, brand: 1.5 },
      },
    });
    const documents: IndexedProduct[] = [];
    for (const product of products) {
      if (!isSellable(product)) continue;
      this.#products.set(product.id, product);
      documents.push({
        id: product.id,
        name: product.name,
        brand: product.brand ?? "",
        category: product.category ?? "",
        sku: product.sku ?? "",
        barcode: product.barcode ?? "",
        // Products stored before the field existed do not have it.
        alias: product.alias ?? "",
      });
      // Barcodes win over SKUs, and SKUs over aliases, when their keys collide.
      if (product.sku) this.#setCode(product.sku, product, false);
      if (product.barcode) this.#setCode(product.barcode, product, true);
    }
    for (const product of this.#products.values()) {
      if (product.alias) this.#setCode(product.alias, product, false);
    }
    this.#index.addAll(documents);
  }

  #setCode(code: string, product: Product, override: boolean) {
    const key = codeKey(code);
    if (key !== "" && (override || !this.#byCode.has(key))) this.#byCode.set(key, product);
  }

  /** Number of sellable products. */
  get size(): number {
    return this.#products.size;
  }

  /** Sellable product by id. */
  get(id: string): Product | undefined {
    return this.#products.get(id);
  }

  /** Product whose barcode, SKU or alias equals the query (what a scanner types). */
  findExact(query: string): Product | undefined {
    const key = codeKey(query);
    return key === "" ? undefined : this.#byCode.get(key);
  }

  search(query: string, synonyms: SynonymGroups = [], limit = 40): SearchHit[] {
    const groups = expandQuery(query, synonyms);
    if (groups.length === 0) return [];
    const hits: SearchHit[] = [];
    const exact = this.findExact(query);
    if (exact) hits.push({ product: exact, match: "exact" });

    const tree: Query = {
      combineWith: "AND",
      queries: groups.map((group) => ({ combineWith: "OR", queries: group })),
    };
    for (const result of this.#index.search(tree)) {
      if (hits.length >= limit) break;
      const product = this.#products.get(String(result.id));
      if (product && product !== exact) hits.push({ product, match: "text" });
    }
    return hits;
  }
}

/**
 * Appends online semantic matches that the local search missed. Unknown or
 * unsellable ids (catalog not pulled yet, product deactivated) are skipped.
 */
export function appendSemanticHits(
  hits: readonly SearchHit[],
  productIds: readonly string[],
  index: ProductSearchIndex,
  limit = 20,
): SearchHit[] {
  const seen = new Set(hits.map((hit) => hit.product.id));
  const merged = [...hits];
  let added = 0;
  for (const id of productIds) {
    if (added >= limit) break;
    const product = index.get(id);
    if (!product || seen.has(id)) continue;
    seen.add(id);
    merged.push({ product, match: "semantic" });
    added++;
  }
  return merged;
}

/** Long digit-only input typed in one go: most likely a barcode scan. */
export function looksLikeBarcode(query: string): boolean {
  return /^\d{8,14}$/.test(query.trim());
}
