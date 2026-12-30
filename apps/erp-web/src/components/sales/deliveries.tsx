"use client";

import { queryOptions, useQuery } from "@tanstack/react-query";
import type { Delivery } from "@ticketya/erp-api/schemas/document-deliveries";
import { formatLimaDateTime } from "@ticketya/shared";
import { useWorkspace } from "@/components/shell/workspace";
import { type Api, parseResponse } from "@/lib/api";

const METHODS: Record<Delivery["method"], string> = {
  a4: "impreso en A4",
  "80mm": "impreso en 80 mm",
  link: "con un enlace",
};

export const deliveriesQuery = (api: Api, id: string) =>
  queryOptions({
    queryKey: ["document-deliveries", id],
    queryFn: async () =>
      (await parseResponse(api["sales-documents"][":id"].deliveries.$get({ param: { id } }))).deliveries,
  });

/** When the customer got it for the first time: from then on it can be credited, but not voided. */
export function FirstDelivery({ id }: { id: string }) {
  const { api } = useWorkspace();
  const { data } = useQuery(deliveriesQuery(api, id));
  if (!data) return "—";
  const [first, ...others] = data;
  if (!first) return "Todavía no";
  return (
    <>
      {formatLimaDateTime(first.at)}
      <span className="block text-muted-foreground">
        {METHODS[first.method]}
        {others.length > 0 ? `, y ${others.length} ${others.length === 1 ? "vez" : "veces"} más` : null}
      </span>
    </>
  );
}
