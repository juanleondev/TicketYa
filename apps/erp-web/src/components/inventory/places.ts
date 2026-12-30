"use client";

import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { type Api, parseResponse } from "@/lib/api";

async function fetchPlaces(api: Api) {
  const query = { includeInactive: "true" } as const;
  const [{ branches }, { warehouses }] = await Promise.all([
    parseResponse(api.branches.$get({ query })),
    parseResponse(api.warehouses.$get({ query })),
  ]);
  return { branches, warehouses };
}
export type Places = Awaited<ReturnType<typeof fetchPlaces>>;

/** Branches and warehouses with the closed ones, whose names old stock and movements still need. */
export const placesQuery = (api: Api) => queryOptions({ queryKey: ["places"], queryFn: () => fetchPlaces(api) });

/** Loads them again when there are rows of a warehouse opened with the screen on, which would have no name. */
export async function refreshPlaces(queryClient: QueryClient, api: Api, warehouseIds: readonly string[]) {
  const known = new Set(queryClient.getQueryData(placesQuery(api).queryKey)?.warehouses.map(({ id }) => id));
  if (warehouseIds.every((id) => known.has(id))) return;
  await queryClient.fetchQuery({ ...placesQuery(api), staleTime: 0 });
}
