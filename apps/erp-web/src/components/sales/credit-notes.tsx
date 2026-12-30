"use client";

import { type QueryClient, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SalesDocument } from "@ticketya/erp-api/schemas/sales-documents";
import type { Role } from "@ticketya/erp-api/session";
import Link from "next/link";
import { useEffect } from "react";
import { ErrorState } from "@/components/common";
import { Section } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { formatMoney } from "@/lib/amounts";
import { type Api, parseResponse } from "@/lib/api";
import { documentNumber, isMoving } from "@/lib/document-status";
import { StatusBadge } from "./status-badge";

type Credited = Pick<SalesDocument, "type" | "status">;

export const isSale = ({ type }: Pick<SalesDocument, "type">) => type === "factura" || type === "boleta";
/** As in the API. */
export const canCredit = (roles: readonly Role[]) => roles.includes("owner");
export const isCreditable = (document: Credited) => isSale(document) && document.status === "accepted";

/** Everything that a credit note changes, once issued and once SUNAT answers. */
export function refreshCredited(client: QueryClient) {
  for (const key of ["sales-document", "credit-notes", "document-movements", "stock", "list"]) {
    void client.invalidateQueries({ queryKey: [key] });
  }
}

/** Reads again what a credit note changes when SUNAT answers while it is on the screen. `waiting`: it has not yet. */
export function useAnswered(waiting: number) {
  const client = useQueryClient();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the cleanup runs when it changes, never on the first one.
  useEffect(() => {
    if (waiting > 0) return () => refreshCredited(client);
  }, [waiting]);
}

export const creditNotesQuery = (api: Api, id: string) =>
  queryOptions({
    queryKey: ["credit-notes", id],
    queryFn: async () => {
      const found = api["sales-documents"].$get({ query: { affectedId: id, pageSize: "100" } });
      return (await parseResponse(found)).documents;
    },
  });

/** The credit notes of a sale, if it has any. */
export function CreditNotes({ document }: { document: SalesDocument }) {
  const { api } = useWorkspace();
  const query = useQuery({
    ...creditNotesQuery(api, document.id),
    refetchInterval: ({ state }) =>
      state.data?.some(({ status }) => isMoving(status)) && state.dataUpdateCount < 20 ? 10_000 : false,
  });
  useAnswered(query.data?.filter(({ status }) => isMoving(status)).length ?? 0);
  if (query.isError && !query.data) {
    return (
      <Section title="Notas de crédito">
        <ErrorState error={query.error} onRetry={query.refetch} />
      </Section>
    );
  }
  if (!query.data?.length) return null;
  return (
    <Section title="Notas de crédito">
      <ul className="grid gap-3 text-sm">
        {query.data.map((note) => (
          <li key={note.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <div className="min-w-0">
              <Link
                href={`/sales/${note.id}`}
                className="font-medium text-primary tabular-nums underline-offset-4 hover:underline"
              >
                {documentNumber(note)}
              </Link>
              <span className="wrap-anywhere block text-muted-foreground">{note.credits?.reason}</span>
            </div>
            <div className="flex items-center gap-3">
              <span className="tabular-nums">{formatMoney(note.total, note.currency)}</span>
              <StatusBadge status={note.status} />
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}
