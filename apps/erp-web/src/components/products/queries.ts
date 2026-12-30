import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Product } from "@ticketya/erp-api/schemas/products";
import { toLimaDateString } from "@ticketya/shared";
import { useWorkspace } from "@/components/shell/workspace";
import { parseResponse } from "@/lib/api";
import { canSeeCosts } from "@/lib/products";

export function useFamilies() {
  const { api } = useWorkspace();
  return useQuery({
    queryKey: ["product-families"],
    queryFn: async () => (await parseResponse(api["product-families"].$get())).families,
  });
}

/** Of every family. */
export function useGroups() {
  const { api } = useWorkspace();
  return useQuery({
    queryKey: ["product-groups"],
    queryFn: async () => (await parseResponse(api["product-groups"].$get({ query: {} }))).groups,
  });
}

export function useBrands() {
  const { api } = useWorkspace();
  return useQuery({
    queryKey: ["brands"],
    queryFn: async () => (await parseResponse(api.brands.$get())).brands,
  });
}

export function useUnits() {
  const { api } = useWorkspace();
  return useQuery({
    queryKey: ["units"],
    queryFn: async () => (await parseResponse(api.units.$get())).units,
  });
}

/** Today's rate, in percent, for `costWarning`: only for who sees the costs. */
export function useIgvRate(): string | undefined {
  const { api, session } = useWorkspace();
  const rates = useQuery({
    // As in the settings screen, which refreshes it.
    queryKey: ["igv-rates", toLimaDateString(new Date())],
    queryFn: () => parseResponse(api["igv-rates"].$get()),
    enabled: canSeeCosts(session),
  });
  return rates.data?.current?.percentage;
}

export const productKey = (id: string) => ["product", id.toLowerCase()];

export function useProductCache() {
  const client = useQueryClient();
  /** Lists out of sight are dropped: they would show the old rows for a moment. */
  function refreshLists() {
    client.removeQueries({ queryKey: ["list"], type: "inactive" });
    client.invalidateQueries({ queryKey: ["list"] });
  }
  return {
    async saved(product: Product) {
      refreshLists();
      // One already on its way would bring back the old data.
      await client.cancelQueries({ queryKey: productKey(product.id) });
      client.setQueryData(productKey(product.id), product);
    },
    /** Someone may have changed or deleted it, or we did and the answer was lost. */
    reload(id?: string) {
      refreshLists();
      if (id) client.invalidateQueries({ queryKey: productKey(id) });
    },
    /** Without asking for it again: its page is about to close. */
    deleted(id: string) {
      refreshLists();
      client.invalidateQueries({ queryKey: productKey(id), refetchType: "none" });
    },
  };
}
