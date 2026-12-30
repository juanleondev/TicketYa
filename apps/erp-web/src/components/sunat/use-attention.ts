import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/components/shell/workspace";
import { parseResponse } from "@/lib/api";

export const ATTENTION_KEY = ["sunat-attention"];

/** How many documents need attention in the branch in use, and whether the sending is paused. */
export function useAttention() {
  const { api, company, branchFilter } = useWorkspace();
  return useQuery({
    queryKey: [...ATTENTION_KEY, branchFilter?.branchId ?? "all"],
    enabled: company !== null && branchFilter !== null,
    queryFn: () => parseResponse(api["sunat-attention"].$get({ query: { ...branchFilter, page: "1", pageSize: "1" } })),
  });
}
