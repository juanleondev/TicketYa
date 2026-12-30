"use client";

import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/components/shell/workspace";
import { parseResponse } from "@/lib/api";

/** Branches and warehouses with the closed ones, whose names old stock and movements still need. */
export function usePlaces() {
  const { api } = useWorkspace();
  return useQuery({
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
}
