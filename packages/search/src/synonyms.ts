import { tokenize } from "./normalize";

/** Tenant-defined synonym groups, e.g. `["grifo", "llave", "cano"]`. */
export type SynonymGroups = ReadonlyArray<ReadonlyArray<string>>;

/**
 * Expands each query token with its synonyms. Returns one array per query
 * token so callers can match "any of" per position.
 */
export function expandQuery(query: string, groups: SynonymGroups): string[][] {
  const index = new Map<string, Set<string>>();
  for (const group of groups) {
    const normalized = group.flatMap((word) => tokenize(word));
    for (const word of normalized) {
      const set = index.get(word) ?? new Set<string>();
      for (const synonym of normalized) set.add(synonym);
      index.set(word, set);
    }
  }
  return tokenize(query).map((token) => [...(index.get(token) ?? new Set([token]))]);
}
