"use client";

import type { LiveProduct, PosBootstrapResponse, Product } from "@ticketya/shared";
import { useEffect, useRef, useState } from "react";
import { parseResponse, posApi } from "../api";
import { askSource, findByCode, LIVE_DEBOUNCE_MS, LIVE_MIN_LENGTH, SourceHealth, toProduct } from "./live-search";
import type { ProductSearchIndex } from "./search";

type LiveSettings = PosBootstrapResponse["liveSearch"];

/**
 * - `disabled`: the tenant has no live source; the local catalog is the only one.
 * - `idle`: nothing to ask yet.
 * - `loading`: waiting for the source.
 * - `live`: `products` come from the source (maybe none).
 * - `copy`: the source did not answer in time; use the synced copy.
 * - `offline`: no connection; use the synced copy.
 */
export type LiveStatus = "disabled" | "idle" | "loading" | "live" | "copy" | "offline";

interface Outcome {
  query: string;
  status: "live" | "copy";
  products: LiveProduct[];
  skipped: number;
}

/** Shared by every search of the session: a source that is down is down for all of them. */
const health = new SourceHealth();

const requestSearch = (q: string) => (signal: AbortSignal) =>
  parseResponse(posApi().api.v1.pos["live-search"].$get({ query: { q } }, { init: { signal } }));

const requestProducts = (productIds: string[]) => (signal: AbortSignal) =>
  parseResponse(posApi().api.v1.pos["live-products"].$post({ json: { productIds } }, { init: { signal } }));

/** Searches the store's own system first, falling back to the copy when it does not answer in time. */
export function useLiveSearch(query: string, settings: LiveSettings, online: boolean) {
  const q = query.trim();
  const timeoutMs = settings?.timeoutMs ?? null;
  const askable = timeoutMs !== null && online && q.length >= LIVE_MIN_LENGTH;
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [attempt, setAttempt] = useState(0);
  const lastAttempt = useRef(0);

  useEffect(() => {
    if (!askable || timeoutMs === null) return;
    const controller = new AbortController();
    const retrying = lastAttempt.current !== attempt;
    lastAttempt.current = attempt;
    // While the source rests, this search shows the copy at once and the request only checks
    // whether it is back: the list the seller is looking at never changes by itself.
    const probing = !retrying && health.isDown();
    setOutcome(probing ? { query: q, status: "copy", products: [], skipped: 0 } : null);
    const timer = window.setTimeout(
      async () => {
        try {
          const answer = await askSource(requestSearch(q), timeoutMs, controller.signal);
          health.report(answer !== null);
          if (!probing) {
            setOutcome({ query: q, status: answer ? "live" : "copy", ...(answer ?? { products: [], skipped: 0 }) });
          }
        } catch {
          // Replaced by another search.
        }
      },
      retrying ? 0 : LIVE_DEBOUNCE_MS,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [q, askable, timeoutMs, attempt]);

  const current = outcome?.query === q ? outcome : null;
  let status: LiveStatus;
  if (timeoutMs === null) status = "disabled";
  else if (!online) status = "offline";
  else if (!askable) status = "idle";
  else status = current?.status ?? "loading";

  return {
    status,
    products: status === "live" ? (current?.products ?? []) : [],
    skipped: status === "live" ? (current?.skipped ?? 0) : 0,
    retry: () => setAttempt((value) => value + 1),
  };
}

const NONE: LiveProduct[] = [];

/** Current price and stock of products found in the copy; empty until (and unless) the source answers. */
export function useConfirmedProducts(productIds: string[], timeoutMs: number | null): LiveProduct[] {
  const key = productIds.join(",");
  const [confirmed, setConfirmed] = useState<{ key: string; products: LiveProduct[] } | null>(null);
  useEffect(() => {
    if (key === "" || timeoutMs === null) return;
    const controller = new AbortController();
    askSource(requestProducts(key.split(",")), timeoutMs, controller.signal)
      .then((answer) => setConfirmed({ key, products: answer?.products ?? [] }))
      .catch(() => {});
    return () => controller.abort();
  }, [key, timeoutMs]);
  return confirmed?.key === key ? confirmed.products : NONE;
}

/**
 * Product of a scanned code. A code the device knows only needs its current
 * price; an unknown one is searched in the source. Either way the copy answers
 * when the source does not.
 */
export async function lookupCode(
  code: string,
  index: ProductSearchIndex,
  settings: LiveSettings,
  online: boolean,
): Promise<{ product: Product; live: boolean } | null> {
  const local = index.findExact(code);
  if (settings && online && !health.isDown()) {
    const request = local ? requestProducts([local.id]) : requestSearch(code.trim());
    const answer = await askSource(request, settings.timeoutMs);
    health.report(answer !== null);
    const products = answer?.products;
    const found = local ? products?.find((item) => item.id === local.id) : findByCode(products ?? [], code);
    if (found) return { product: toProduct(found), live: true };
  }
  return local ? { product: local, live: false } : null;
}
