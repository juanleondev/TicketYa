"use client";

import type { PendingRefund } from "@ticketya/erp-api/schemas/refunds";
import { useCallback, useMemo, useState } from "react";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { parseResponse } from "@/lib/api";
import { branchColumn } from "@/lib/branches";
import { documentName } from "@/lib/collections";
import { excelDate, formatDate } from "@/lib/dates";
import type { Column, ListQuery } from "@/lib/list";
import { useCollectionsNotice, useDebtPlace } from "./collections-notice";
import { amountColumn, currencyColumn, customerColumns } from "./money-columns";
import { RefundDialog } from "./refund-dialog";
import { refundReasonColumns } from "./refund-list";

const COLUMNS: Column<PendingRefund>[] = [
  { header: "Fecha", cell: ({ date }) => formatDate(date), excel: ({ date }) => excelDate(date), width: 12 },
  ...customerColumns<PendingRefund>(),
  ...refundReasonColumns<PendingRefund>(),
  currencyColumn(),
  { ...amountColumn("Total", ({ toReturn }) => toReturn), cell: undefined },
  { ...amountColumn("Devuelto", ({ returned }) => returned), cell: undefined },
  amountColumn("Falta devolver", ({ pending }) => pending),
];

/** Money of customers that nobody gave back yet, the oldest first. */
export function PendingRefundList() {
  const { api, session, branch: current } = useWorkspace();
  const { place, branchFilter } = useDebtPlace();
  const branch = place === "all" ? null : current;
  const notice = useCollectionsNotice();
  // Here and not in its row, which goes away when someone else gives it back: the form must not look saved.
  const [returning, setReturning] = useState<PendingRefund | null>(null);
  const fetchPage = useCallback(
    async (query: ListQuery) => {
      const { pending, total } = await parseResponse(
        api.refunds.pending.$get({ query: { ...query, ...branchFilter } }),
      );
      return { rows: pending, total };
    },
    [api, branchFilter],
  );
  // As in the API: it is money that leaves the business.
  const owner = session.roles.includes("owner");
  const columns = useMemo(() => {
    const shown = branch ? COLUMNS : COLUMNS.toSpliced(1, 0, branchColumn<PendingRefund>());
    if (!owner) return shown;
    const action: Column<PendingRefund> = {
      header: "Acción",
      cell: (row) => (
        <Button variant="outline" className="h-11 lg:h-8" onClick={() => setReturning(row)}>
          Devolver
          <span className="sr-only"> {documentName(row.creditNote ?? row.sale)}</span>
        </Button>
      ),
    };
    return [...shown, action];
  }, [branch, owner]);
  if (notice) return notice;
  return (
    <>
      <DataList
        queryKey={["pending-refunds", place]}
        fetchPage={fetchPage}
        columns={columns}
        rowKey={({ creditId }) => creditId}
        exportName={`por devolver ${branch?.name ?? "todas las sucursales"}`.toLowerCase()}
        empty={{
          title: branch ? `No hay dinero por devolver en ${branch.name}` : "No hay dinero por devolver",
          description: "Aquí aparece lo que un cliente ya pagó cuando su venta se anula o recibe una nota de crédito.",
        }}
      />
      {returning ? <RefundDialog credit={returning} onClose={() => setReturning(null)} /> : null}
    </>
  );
}
