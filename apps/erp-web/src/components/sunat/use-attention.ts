import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspace } from "@/components/shell/workspace";
import { parseResponse } from "@/lib/api";

export const ATTENTION_KEY = ["sunat-attention"];

export const SENDING_KEY = ["sunat-sending"];

/** The calls to SUNAT for one document or guide. */
export const DOCUMENT_SENDING_KEY = ["document-sending"];

/** SUNAT answers a moment after sending: what it usually takes. */
export const waitForAnswer = () => new Promise((resolve) => setTimeout(resolve, 4000));

/** Everything that says how the sending goes, read again. */
export function useRefreshSending() {
  const queryClient = useQueryClient();
  return () => {
    for (const queryKey of [
      SENDING_KEY,
      ATTENTION_KEY,
      ["list"],
      ["sales-document"],
      ["despatch-guide"],
      DOCUMENT_SENDING_KEY,
    ])
      queryClient.invalidateQueries({ queryKey });
  };
}

/** How many documents need attention, in one branch or in all the user may see, and whether they are being sent. */
export function useAttention(branchId?: string) {
  const { api, company, branchFilter } = useWorkspace();
  return useQuery({
    queryKey: [...ATTENTION_KEY, branchId ?? "all"],
    enabled: company !== null && branchFilter !== null,
    queryFn: () =>
      parseResponse(
        api["sunat-attention"].$get({ query: { ...(branchId && { branchId }), page: "1", pageSize: "1" } }),
      ),
  });
}
