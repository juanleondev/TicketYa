"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PendingRefund } from "@ticketya/erp-api/schemas/refunds";
import { useCallback, useMemo } from "react";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { apiErrorMessage, parseResponse } from "@/lib/api";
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
  const client = useQueryClient();
  // Read again when it opens: the list may not show yet what was given back in a form whose answer was lost.
  // Here and not in its row, which goes away when someone else gives it back: the form must not look saved.
  const opening = useMutation({
    mutationFn: async (creditId: string) => {
      const query = { creditId, page: "1", pageSize: "1" };
      return (await parseResponse(api.refunds.pending.$get({ query }))).pending[0] ?? null;
    },
    onSuccess: (credit) => (credit ? undefined : client.invalidateQueries({ queryKey: ["list"] })),
  });
  const { mutate: open, isPending } = opening;
  const problem = opening.error
    ? apiErrorMessage(opening.error)
    : opening.data === null
      ? "Este dinero ya se devolvió."
      : null;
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
        <Button variant="outline" className="h-11 lg:h-8" disabled={isPending} onClick={() => open(row.creditId)}>
          Devolver
          <span className="sr-only"> {documentName(row.creditNote ?? row.sale)}</span>
        </Button>
      ),
    };
    return [...shown, action];
  }, [branch, owner, open, isPending]);
  if (notice) return notice;
  return (
    <>
      {problem ? (
        <p role="alert" className="mb-4 text-destructive text-sm">
          {problem}
        </p>
      ) : null}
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
      {opening.data ? <RefundDialog credit={opening.data} onClose={opening.reset} /> : null}
    </>
  );
}
