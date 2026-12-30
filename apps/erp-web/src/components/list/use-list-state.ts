"use client";

import { usePathname, useSearchParams } from "next/navigation";
import type { ListFilters } from "@/lib/list";

/**
 * Page and filters of a list, kept in the address: reloading, going back or sharing the link shows
 * the same rows.
 */
export function useListState(names: readonly string[]) {
  const params = useSearchParams();
  const pathname = usePathname();
  const filters: ListFilters = {};
  for (const name of names) {
    const value = params.get(name);
    if (value) filters[name] = value;
  }
  const page = Number(params.get("page"));

  function update(changes: ListFilters) {
    // The current address, not `params`: two changes can arrive before the next render.
    const next = new URLSearchParams(window.location.search);
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    window.history.replaceState(null, "", next.size > 0 ? `${pathname}?${next}` : pathname);
  }

  return {
    filters,
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    setPage: (value: number) => update({ page: value > 1 ? String(value) : undefined }),
    /** Goes back to the first page: the rows are others. */
    setFilters: (changes: ListFilters) => update({ ...changes, page: undefined }),
  };
}
