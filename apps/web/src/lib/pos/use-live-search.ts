"use client";

import type { LiveProduct, PosBootstrapResponse, Product } from "@ticketya/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { parseResponse, posApi } from "../api";
import { askSource, checkResult, findByCode, type ProductCheck, SourceHealth, toProduct } from "./live-search";
import type { ProductSearchIndex } from "./search";

type LiveSettings = PosBootstrapResponse["liveSearch"];

/** Missing in bootstraps stored before a source could answer only about known products. */
export const isSearchable = (settings: LiveSettings) => settings !== null && settings.searchable !== false;

/** Shared by every scan of the session, so a source that is down does not slow each one. */
const health = new SourceHealth();

const requestSearch = (q: string) => (signal: AbortSignal) =>
  parseResponse(posApi().api.v1.pos["live-search"].$get({ query: { q } }, { init: { signal } }));

const requestProducts = (productIds: string[]) => (signal: AbortSignal) =>
  parseResponse(posApi().api.v1.pos["live-products"].$post({ json: { productIds } }, { init: { signal } }));

/**
 * - `idle`: showing the copy; the seller has not asked the source for this text.
 * - `loading`: waiting for the source.
 * - `live`: `products` come from the source (maybe none).
 * - `failed`: the source did not answer in time; still showing the copy.
 */
export type SourceSearchStatus = "idle" | "loading" | "live" | "failed";

interface SourceSearch {
  query: string;
  status: SourceSearchStatus;
  products: LiveProduct[];
  skipped: number;
}

const IDLE: SourceSearch = { query: "", status: "idle", products: [], skipped: 0 };

/** Search in the store's own system, only when the seller asks for it: the copy may miss a new product. */
export function useSourceSearch(query: string, settings: LiveSettings) {
  const q = query.trim();
  const timeoutMs = settings?.timeoutMs ?? null;
  const [state, setState] = useState<SourceSearch>(IDLE);
  const controller = useRef<AbortController | null>(null);

  // Another text goes back to the copy and drops the pending request.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the text changes.
  useEffect(() => {
    setState(IDLE);
    return () => controller.current?.abort();
  }, [q]);

  const ask = useCallback(async () => {
    if (timeoutMs === null) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setState({ ...IDLE, query: q, status: "loading" });
    try {
      const answer = await askSource(requestSearch(q), timeoutMs, current.signal);
      health.report(answer !== null);
      setState({ query: q, status: answer ? "live" : "failed", ...(answer ?? { products: [], skipped: 0 }) });
    } catch {
      // Replaced by another text.
    }
  }, [q, timeoutMs]);

  return { ...(state.query === q ? state : IDLE), ask };
}

/** Asks the source for the current price and stock of the product the seller opened. */
export function useProductCheck(productId: string | null, settings: LiveSettings, online: boolean) {
  const timeoutMs = settings?.timeoutMs ?? null;
  const [result, setResult] = useState<{ key: string; check: ProductCheck } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = `${productId}:${attempt}`;

  useEffect(() => {
    if (productId === null || timeoutMs === null || !online) return;
    const controller = new AbortController();
    askSource(requestProducts([productId]), timeoutMs, controller.signal)
      .then((answer) => setResult({ key, check: checkResult(answer, productId) }))
      .catch(() => {});
    return () => controller.abort();
  }, [key, productId, timeoutMs, online]);

  // An answer that already arrived stays valid if the connection drops afterwards.
  let check: ProductCheck;
  if (result?.key === key) check = result.check;
  else check = online ? { status: "checking" } : { status: "offline" };
  return { check, retry: () => setAttempt((value) => value + 1) };
}

/**
 * Product of a scanned code. A code the device knows only needs its current
 * price and stock; an unknown one is searched in the source, if it can. Either way the
 * copy answers when the source does not.
 */
export async function lookupCode(
  code: string,
  index: ProductSearchIndex,
  settings: LiveSettings,
  online: boolean,
): Promise<{ product: Product; live?: Pick<LiveProduct, "stock" | "otherBranches"> } | null> {
  const local = index.findExact(code);
  if (settings && (local || isSearchable(settings)) && online && !health.isDown()) {
    const request = local ? requestProducts([local.id]) : requestSearch(code.trim());
    const answer = await askSource(request, settings.timeoutMs);
    health.report(answer !== null);
    const products = answer?.products;
    const found = local ? products?.find((item) => item.id === local.id) : findByCode(products ?? [], code);
    if (found) return { product: toProduct(found), live: { stock: found.stock, otherBranches: found.otherBranches } };
  }
  return local ? { product: local } : null;
}
