"use client";

import type { CollectionSummary } from "@ticketya/erp-api/schemas/collections";
import Link from "next/link";
import { useCallback, useMemo } from "react";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Badge } from "@/components/ui/badge";
import { formatMoney } from "@/lib/amounts";
import { parseResponse } from "@/lib/api";
import { branchColumn } from "@/lib/branches";
import { COLLECTION_METHODS, type CollectionMethod, CURRENCY_NAMES, PAYMENTS_PATH } from "@/lib/collections";
import { excelDate, formatDate } from "@/lib/dates";
import type { Column, ListQuery } from "@/lib/list";
import { cn } from "@/lib/utils";
import { useCollectionsNotice, useDebtPlace } from "./collections-notice";

const COLUMNS: Column<CollectionSummary>[] = [
  {
    header: "Fecha",
    cell: ({ id, receivedDate }) => (
      <Link
        href={`${PAYMENTS_PATH}/${id}`}
        className="font-medium text-primary tabular-nums underline-offset-4 hover:underline"
      >
        {formatDate(receivedDate)}
      </Link>
    ),
    excel: ({ receivedDate }) => excelDate(receivedDate),
    width: 12,
  },
  {
    header: "Cliente",
    cell: ({ customer }) => (
      <>
        <span className="line-clamp-2 whitespace-normal">{customer.name}</span>
        <span className="block text-muted-foreground tabular-nums">{customer.docNumber}</span>
      </>
    ),
    excel: ({ customer }) => customer.name,
    width: 40,
    className: "w-full max-w-0 min-w-48",
  },
  { header: "Documento", excel: ({ customer }) => customer.docNumber, width: 14 },
  {
    header: "Medio de pago",
    cell: ({ method, reference }) => (
      <>
        {COLLECTION_METHODS[method]}
        {reference ? (
          <span className="wrap-anywhere block max-w-56 whitespace-normal text-muted-foreground">{reference}</span>
        ) : null}
      </>
    ),
    excel: ({ method }) => COLLECTION_METHODS[method],
    width: 18,
    className: "min-w-40",
  },
  { header: "N.º de operación", excel: ({ reference }) => reference, width: 24 },
  {
    header: "Estado",
    cell: ({ voidedAt }) => (voidedAt ? <Badge variant="destructive">Anulado</Badge> : null),
    excel: ({ voidedAt }) => (voidedAt ? "Anulado" : "Vigente"),
    width: 10,
  },
  { header: "Motivo de anulación", excel: ({ voidReason }) => voidReason, width: 30 },
  { header: "Moneda", excel: ({ currency }) => CURRENCY_NAMES[currency], width: 10 },
  {
    header: "Monto",
    cell: ({ total, currency, voidedAt }) => (
      <span className={cn("tabular-nums", voidedAt && "text-muted-foreground line-through")}>
        {formatMoney(total, currency)}
      </span>
    ),
    excel: ({ total }) => ({ type: "decimal", value: total }),
    width: 14,
    className: "text-right",
  },
];

/** The money that customers paid, the last first. */
export function PaymentList() {
  const { api, branch: current } = useWorkspace();
  const { place, branchFilter } = useDebtPlace();
  const branch = place === "all" ? null : current;
  const notice = useCollectionsNotice();
  const fetchPage = useCallback(
    async ({ method, status, ...query }: ListQuery) => {
      const { collections, total } = await parseResponse(
        api.collections.$get({
          query: {
            ...{ ...query, ...branchFilter },
            method: method as CollectionMethod | undefined,
            status: status as "active" | "voided" | undefined,
          },
        }),
      );
      return { rows: collections, total };
    },
    [api, branchFilter],
  );
  const columns = useMemo(
    () => (branch ? COLUMNS : COLUMNS.toSpliced(2, 0, branchColumn<CollectionSummary>())),
    [branch],
  );
  if (notice) return notice;
  return (
    <DataList
      queryKey={["collections", place]}
      fetchPage={fetchPage}
      columns={columns}
      rowKey={({ id }) => id}
      dates
      selects={{
        method: { label: "Medio", options: COLLECTION_METHODS, all: "Todos" },
        status: { label: "Estado", options: { active: "Vigentes", voided: "Anulados" }, all: "Todos" },
      }}
      exportName={`cobros ${branch?.name ?? "todas las sucursales"}`.toLowerCase()}
      empty={{
        title: branch ? `Todavía no hay cobros en ${branch.name}` : "Todavía no hay cobros",
        description: "Registra uno desde el estado de cuenta del cliente que te paga.",
      }}
    />
  );
}
