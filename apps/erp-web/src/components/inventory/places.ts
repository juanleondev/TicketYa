"use client";

import { queryOptions } from "@tanstack/react-query";
import { type Api, parseResponse } from "@/lib/api";

/** Branches and warehouses with the closed ones, whose names old stock and movements still need. */
export const placesQuery = (api: Api) =>
  queryOptions({
    queryKey: ["places"],
    queryFn: async () => {
      const query = { includeInactive: "true" } as const;
      const [{ branches }, { warehouses }] = await Promise.all([
        parseResponse(api.branches.$get({ query })),
        parseResponse(api.warehouses.$get({ query })),
      ]);
      return { branches, warehouses };
    },
  });
