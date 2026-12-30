"use client";

import type { CollectionSummary } from "@ticketya/erp-api/schemas/collections";
import { useCallback, useMemo } from "react";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { parseResponse } from "@/lib/api";
import { branchColumn } from "@/lib/branches";
import { COLLECTION_METHODS, type CollectionMethod, PAYMENTS_PATH } from "@/lib/collections";
import type { Column, ListQuery } from "@/lib/list";
import { useCollectionsNotice, useDebtPlace } from "./collections-notice";
import {
  amountColumn,
  currencyColumn,
  customerColumns,
  dateColumn,
  methodColumns,
  statusColumns,
} from "./money-columns";

const COLUMNS: Column<CollectionSummary>[] = [
  dateColumn(
    ({ receivedDate }) => receivedDate,
    ({ id }) => `${PAYMENTS_PATH}/${id}`,
  ),
  ...customerColumns<CollectionSummary>(),
  ...methodColumns<CollectionSummary>(),
  ...statusColumns<CollectionSummary>(),
  currencyColumn(),
  amountColumn("Monto", ({ total }) => total),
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
