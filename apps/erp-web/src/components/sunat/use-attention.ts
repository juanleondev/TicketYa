import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspace } from "@/components/shell/workspace";
import { parseResponse } from "@/lib/api";

export const ATTENTION_KEY = ["sunat-attention"];

export const SENDING_KEY = ["sunat-sending"];

/** SUNAT answers a moment after sending: what it usually takes. */
export const waitForAnswer = () => new Promise((resolve) => setTimeout(resolve, 4000));

/** Everything that says how the sending goes, read again. */
export function useRefreshSending() {
  const queryClient = useQueryClient();
  return () => {
    for (const queryKey of [SENDING_KEY, ATTENTION_KEY, ["list"]]) queryClient.invalidateQueries({ queryKey });
  };
}

/** How many documents need attention in the branch in use, and whether the sending is paused. */
export function useAttention() {
  const { api, company, branchFilter } = useWorkspace();
  return useQuery({
    queryKey: [...ATTENTION_KEY, branchFilter?.branchId ?? "all"],
    enabled: company !== null && branchFilter !== null,
    queryFn: () => parseResponse(api["sunat-attention"].$get({ query: { ...branchFilter, page: "1", pageSize: "1" } })),
  });
}
