"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { startTransition, useEffect, useRef, useState } from "react";
import type { ListFilters } from "@/lib/list";

const address = () => new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);

/**
 * Page and filters of a list, kept in the address: reloading, going back or sharing the link shows
 * the same rows. Not the search (`q`), which stays in memory: people search names and documents, and
 * addresses end up in logs. `source` identifies the data; another one starts on the first page.
 */
export function useListState(names: readonly string[], source: string) {
  const params = useSearchParams();
  const pathname = usePathname();
  const current = params.toString();
  const [q, setQ] = useState("");
  const latestQ = useRef("");
  // The fields keep what is being typed, which is applied a moment later. They only start again,
  // with a new `resetKey`, when the filters change from outside: a link, or going back.
  const [resetKey, setResetKey] = useState(0);
  const written = useRef(current);

  function restart() {
    latestQ.current = "";
    startTransition(() => setQ(""));
    setResetKey((key) => key + 1);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the address changes.
  useEffect(() => {
    // `params` may still be behind the address, which already has something newer of ours.
    if (current !== address().toString() || current === written.current) return;
    written.current = current;
    restart();
  }, [current]);

  function read(from: Pick<URLSearchParams, "get">, search: string): ListFilters {
    const filters: ListFilters = search ? { q: search } : {};
    for (const name of names) {
      const value = from.get(name);
      if (value) filters[name] = value;
    }
    return filters;
  }

  function write(changes: ListFilters) {
    // The current address, not `params`: two changes can arrive before the next render.
    const next = address();
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    written.current = next.toString();
    window.history.replaceState(null, "", written.current ? `${pathname}?${written.current}` : pathname);
  }

  const [pageSource, setPageSource] = useState(source);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the data is another.
  useEffect(() => {
    if (source === pageSource) return;
    write({ page: undefined });
    // Together with the address, which Next also changes in a transition.
    startTransition(() => setPageSource(source));
  }, [source]);

  // On arriving from another list, the first render still finds the address of that one.
  const onScreen = () => typeof window !== "undefined" && window.location.pathname === pathname;
  const page = Number(params.get("page"));
  return {
    filters: read(params, q),
    /**
     * The filters right now, for what starts with a click: leaving a field with that same click
     * applies its filter, and `filters` does not have it until the next render.
     */
    latestFilters: () => read(onScreen() ? address() : params, latestQ.current),
    resetKey,
    page: source === pageSource && Number.isSafeInteger(page) && page > 0 ? page : 1,
    setPage: (value: number) => {
      // The click also applied a filter: it was for a page of the previous rows.
      if (address().toString() !== current || latestQ.current !== q) return;
      write({ page: value > 1 ? String(value) : undefined });
    },
    /** Both go back to the first page: the rows are others. */
    setFilter: (name: string, value: string) => write({ [name]: value, page: undefined }),
    setSearch: (value: string) => {
      latestQ.current = value;
      write({ page: undefined });
      startTransition(() => setQ(value));
    },
    clearFilters: () => {
      // Also those not on offer now, such as one that only makes sense in a branch: they would come back later.
      write(Object.fromEntries([...address().keys()].map((name) => [name, undefined])));
      restart();
    },
  };
}
