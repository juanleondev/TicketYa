import { useQuery } from "@tanstack/react-query";
import type { SalesDocument } from "@ticketya/erp-api/schemas/sales-documents";
import type { Role } from "@ticketya/erp-api/session";
import { useWorkspace } from "@/components/shell/workspace";
import { DOCUMENT_SENDING_KEY } from "@/components/sunat/use-attention";
import { parseResponse } from "@/lib/api";
import { type DocumentStatus, isMoving } from "@/lib/document-status";

/** As in the API. */
export const readsSending = (roles: readonly Role[]) => roles.some((role) => role !== "warehouse");

/** Where a document is with SUNAT, followed while it changes. */
export function useSending({ id, status }: Pick<SalesDocument, "id" | "status">) {
  const { api, session } = useWorkspace();
  return useQuery({
    // The document is read again until its state changes, and this follows.
    queryKey: [...DOCUMENT_SENDING_KEY, id, status],
    queryFn: async () => (await parseResponse(api["sales-documents"][":id"].sending.$get({ param: { id } }))).sending,
    enabled: readsSending(session.roles),
    placeholderData: (before) => before,
    refetchInterval: ({ state }) =>
      isMoving((state.data?.status as DocumentStatus | undefined) ?? status) && state.dataUpdateCount < 20
        ? 10_000
        : false,
  });
}
