import type { LiveProduct, PosLiveSearchResponse, Product } from "@ticketya/shared";
import { codeKey, type SearchHit } from "./search";

/** Pause while typing before the source is asked, so a word costs one request. */
export const LIVE_DEBOUNCE_MS = 300;
/** After a failure, searches use the copy for this long instead of waiting for the source again. */
export const SOURCE_REST_MS = 30_000;
/** Shortest query sent to the source. */
export const LIVE_MIN_LENGTH = 2;

export interface LiveAnswer {
  products: LiveProduct[];
  /** Matches without a price in soles, which cannot be sold. */
  skipped: number;
}

/**
 * Asks the source for at most `timeoutMs`, counted on the device so a slow
 * network also falls back in time. Null when it failed or did not answer; a
 * late answer is discarded. Rejects only when `outer` aborts the request.
 */
export async function askSource(
  request: (signal: AbortSignal) => Promise<PosLiveSearchResponse>,
  timeoutMs: number,
  outer?: AbortSignal,
): Promise<LiveAnswer | null> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  outer?.addEventListener("abort", abort);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const answer = await Promise.race([request(controller.signal).catch(() => null), timeout]);
    outer?.throwIfAborted();
    return answer?.available ? { products: answer.products, skipped: answer.skipped ?? 0 } : null;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", abort);
    controller.abort();
  }
}

/** Remembers that the source failed, so sellers do not wait for it on every search. */
export class SourceHealth {
  #downUntil = 0;

  isDown(now = Date.now()): boolean {
    return now < this.#downUntil;
  }

  report(answered: boolean, now = Date.now()): void {
    this.#downUntil = answered ? 0 : now + SOURCE_REST_MS;
  }
}

/** The live product as the cart and the result cards use catalog products. */
export function toProduct({ stock: _stock, ...product }: LiveProduct): Product {
  return { ...product, active: true, deleted: false, version: 0 };
}

/** Results of the source, in its order; an exact code goes first, as in the local search. */
export function liveHits(products: readonly LiveProduct[], query: string): SearchHit[] {
  const exact = findByCode(products, query);
  const hits = products.map(
    (item): SearchHit => ({
      product: toProduct(item),
      match: item === exact ? "exact" : "text",
      live: { stock: item.stock },
    }),
  );
  return hits.sort((a, b) => Number(b.match === "exact") - Number(a.match === "exact"));
}

/** Product whose SKU, barcode or alias is exactly the code. */
export function findByCode<T extends Pick<Product, "sku" | "barcode" | "alias">>(
  products: readonly T[],
  code: string,
): T | undefined {
  const key = codeKey(code);
  if (key === "") return undefined;
  const matches = (field: "barcode" | "sku" | "alias") =>
    products.find((item) => item[field] && codeKey(item[field]) === key);
  return matches("barcode") ?? matches("sku") ?? matches("alias");
}

/** Similar products of the copy, with the price and stock the source confirmed for them. */
export function similarHits(hits: readonly SearchHit[], confirmed: readonly LiveProduct[]): SearchHit[] {
  const byId = new Map(confirmed.map((item) => [item.id, item]));
  return hits.map((hit) => {
    const item = byId.get(hit.product.id);
    return item
      ? { ...hit, product: toProduct(item), similar: true, live: { stock: item.stock } }
      : { ...hit, similar: true };
  });
}
