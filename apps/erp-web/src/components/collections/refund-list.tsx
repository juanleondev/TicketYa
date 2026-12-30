"use client";

import type { Refund } from "@ticketya/erp-api/schemas/refunds";
import { useCallback, useMemo } from "react";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { parseResponse } from "@/lib/api";
import { branchColumn } from "@/lib/branches";
import { documentName, REFUNDS_PATH } from "@/lib/collections";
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

/** What the money is given back for: a credit note, or a sale that was undone. */
export const refundReasonColumns = <Row extends Pick<Refund, "sale" | "creditNote">>(): Column<Row>[] => [
  {
    header: "Por",
    cell: ({ sale, creditNote }) => (
      <>
        {creditNote ? documentName(creditNote) : "Venta anulada"}
        <span className="block text-muted-foreground">{documentName(sale)}</span>
      </>
    ),
    excel: ({ creditNote }) => (creditNote ? documentName(creditNote) : "Venta anulada"),
    width: 26,
  },
  { header: "Venta", excel: ({ sale }) => documentName(sale), width: 20 },
];

const COLUMNS: Column<Refund>[] = [
  dateColumn(
    ({ refundedDate }) => refundedDate,
    ({ id }) => `${REFUNDS_PATH}/${id}`,
  ),
  ...customerColumns<Refund>(),
  ...refundReasonColumns<Refund>(),
  ...methodColumns<Refund>(),
  ...statusColumns<Refund>(true),
  currencyColumn(),
  amountColumn("Monto", ({ amount }) => amount),
];

/** The money given back to customers, the last first. */
export function RefundList() {
  const { api, session, branch: current } = useWorkspace();
  const { place, branchFilter } = useDebtPlace();
  const branch = place === "all" ? null : current;
  const notice = useCollectionsNotice();
  const fetchPage = useCallback(
    async ({ status, ...query }: ListQuery) => {
      const { refunds, total } = await parseResponse(
        api.refunds.$get({
          query: { ...query, ...branchFilter, status: status as "active" | "voided" | undefined },
        }),
      );
      return { rows: refunds, total };
    },
    [api, branchFilter],
  );
  const columns = useMemo(() => (branch ? COLUMNS : COLUMNS.toSpliced(1, 0, branchColumn<Refund>())), [branch]);
  if (notice) return notice;
  return (
    <DataList
      queryKey={["refunds", place]}
      fetchPage={fetchPage}
      columns={columns}
      rowKey={({ id }) => id}
      dates
      selects={{ status: { label: "Estado", options: { active: "Vigentes", voided: "Anuladas" }, all: "Todas" } }}
      exportName={`devoluciones ${branch?.name ?? "todas las sucursales"}`.toLowerCase()}
      empty={{
        title: branch ? `Todavía no hay devoluciones en ${branch.name}` : "Todavía no hay devoluciones",
        description: session.roles.includes("owner")
          ? "Registra una desde «Por devolver»."
          : "Aquí verás el dinero que el dueño devuelva a tus clientes.",
      }}
    />
  );
}
