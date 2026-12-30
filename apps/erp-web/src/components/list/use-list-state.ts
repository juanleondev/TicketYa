"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { startTransition, useEffect, useRef, useState } from "react";
import type { ListFilters } from "@/lib/list";

const address = () => new URLSearchParams(window.location.search);

function readFilters(params: Pick<URLSearchParams, "get">, names: readonly string[]): ListFilters {
  return filters;
}

/**
 * Page and filters of a list, kept in the address: reloading, going back or sharing the link shows
 * the same rows. `source` identifies the data; another one starts on the first page.
 */
export function useListState(names: readonly string[], source: string) {
  const params = useSearchParams();
  const pathname = usePathname();
  const current = params.toString();
  // The fields keep what is being typed, which the address gets a moment later. They only start
  // again, with a new `resetKey`, when the filters change from outside: a link, or going back.
  const [resetKey, setResetKey] = useState(0);
  const written = useRef<string | null>(current);
  useEffect(() => {
    // `params` may still be behind the address, which already has something newer of ours.
    if (current !== address().toString() || current === written.current) return;
    written.current = current;
    setResetKey((key) => key + 1);
  }, [current]);

  function update(changes: ListFilters) {
    // The current address, not `params`: two changes can arrive before the next render.
    const next = address();
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    const query = next.toString();
    written.current = query;
    window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
  }

  const [pageSource, setPageSource] = useState(source);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the data is another.
  useEffect(() => {
    if (source === pageSource) return;
    update({ page: undefined });
    // Together with the address, which Next also changes in a transition.
    startTransition(() => setPageSource(source));
  }, [source]);

  const filters: ListFilters = {};
  for (const name of names) {
    const value = params.get(name);
    if (value) filters[name] = value;
  }
  const page = Number(params.get("page"));
  return {
    filters: readFilters(params, names),
    /**
     * The filters of the address, for what starts with a click: leaving a field with that same click
     * applies its filter, and `filters` does not have it until the next render.
     */
    latestFilters: () => readFilters(address(), names),
    resetKey,
    page: source === pageSource && Number.isSafeInteger(page) && page > 0 ? page : 1,
    setPage: (value: number) => {
      // The click also applied a filter: it was for a page of the previous rows.
      if (address().toString() !== current) return;
      update({ page: value > 1 ? String(value) : undefined });
    },
    /** Goes back to the first page: the rows are others. */
    setFilters: (changes: ListFilters) => update({ ...changes, page: undefined }),
    clearFilters: () => {
      update(Object.fromEntries([...names, "page"].map((name) => [name, undefined])));
      // As if it came from outside: the fields start again once the address has changed.
      written.current = null;
    },
  };
}
