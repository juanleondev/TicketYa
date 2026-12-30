"use client";

import type { Transfer } from "@ticketya/erp-api/schemas/stock-transfers";
import { formatLimaDateTime, toLimaExcelSerial } from "@ticketya/shared";
import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { useCallback } from "react";
import { PageHeader } from "@/components/common";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { buttonVariants } from "@/components/ui/button";
import { parseResponse } from "@/lib/api";
import type { Column, ListQuery } from "@/lib/list";
import { canMoveStock, describeEnd, describeStatus, TRANSFER_STATUSES } from "@/lib/transfers";
import { cn } from "@/lib/utils";
import { useBranchNotice } from "./branch-notice";
import { TransferStatus } from "./transfer-status";

const DIRECTIONS = { in: "Llegan aquí", out: "Salen de aquí" } as const;

const dateCell = (date: string | null) => (date ? ({ type: "date", value: toLimaExcelSerial(date) } as const) : null);

const COLUMNS: Column<Transfer>[] = [
  {
    header: "Traslado",
    cell: ({ id, number }) => (
      <Link
        href={`/inventory/transfers/${id}`}
        className="font-medium text-primary tabular-nums underline-offset-4 hover:underline"
      >
        N.º {number}
      </Link>
    ),
    excel: ({ number }) => number,
    width: 10,
  },
  {
    header: "Enviado",
    cell: ({ sentAt }) => <span className="tabular-nums">{formatLimaDateTime(sentAt)}</span>,
    excel: ({ sentAt }) => dateCell(sentAt),
    width: 18,
  },
  { header: "Sale de", cell: ({ from }) => describeEnd(from), excel: ({ from }) => describeEnd(from), width: 30 },
  { header: "Llega a", cell: ({ to }) => describeEnd(to), excel: ({ to }) => describeEnd(to), width: 30 },
  {
    header: "Estado",
    cell: (transfer) => <TransferStatus transfer={transfer} />,
    excel: describeStatus,
    width: 24,
  },
  { header: "Recibido", excel: ({ receivedAt }) => dateCell(receivedAt), width: 18 },
  { header: "Anulado", excel: ({ cancelledAt }) => dateCell(cancelledAt), width: 18 },
  {
    header: "Notas",
    excel: ({ note, receivedNote, cancelReason }) => [note, receivedNote, cancelReason].filter(Boolean).join(" · "),
    width: 50,
  },
];

export function TransferList() {
  const { api, session, branch, branchFilter, readOnly } = useWorkspace();
  const notice = useBranchNotice();
  const branchId = branchFilter?.branchId;
  const fetchPage = useCallback(
    async ({ status, direction, withDifferences, ...query }: ListQuery) => {
      const { transfers, total } = await parseResponse(
        api["stock-transfers"].$get({
          query: {
            ...query,
            ...branchFilter,
            status: status as Transfer["status"] | undefined,
            // It stays in the address on going to all the branches, where nothing is «aquí».
            direction: branchFilter?.branchId ? (direction as keyof typeof DIRECTIONS | undefined) : undefined,
            withDifferences: withDifferences as "true" | undefined,
          },
        }),
      );
      return { rows: transfers, total };
    },
    [api, branchFilter],
  );
  return (
    <>
      <PageHeader
        title="Traslados"
        description="Lo que va de un almacén a otro: lo envía uno y lo recibe el otro."
        actions={
          canMoveStock(session.roles) && !readOnly ? (
            <Link href="/inventory/transfers/new" className={cn(buttonVariants({ size: "lg" }), "h-11 lg:h-9")}>
              <PlusIcon /> Nuevo traslado
            </Link>
          ) : null
        }
      />
      {notice ?? (
        <DataList
          queryKey={["transfers", branchId ?? "all"]}
          fetchPage={fetchPage}
          columns={COLUMNS}
          rowKey={({ id }) => id}
          selects={{
            status: { label: "Estado", options: TRANSFER_STATUSES },
            ...(branch && { direction: { label: "Dirección", options: DIRECTIONS } }),
            withDifferences: { label: "Diferencias", options: { true: "Con diferencias" } },
          }}
          exportName={`traslados ${branch?.name ?? "todas las sucursales"}`}
          empty={{
            title: "Todavía no hay traslados",
            description: "Aquí verás lo que está en camino y lo que ya llegó.",
          }}
        />
      )}
    </>
  );
}
