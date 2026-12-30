"use client";

import type { Adjustment } from "@ticketya/erp-api/schemas/stock-adjustments";
import { formatLimaDateTime, toLimaExcelSerial } from "@ticketya/shared";
import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useMemo } from "react";
import { PageHeader } from "@/components/common";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { buttonVariants } from "@/components/ui/button";
import { parseResponse } from "@/lib/api";
import { branchColumn } from "@/lib/branches";
import type { Column, ListQuery } from "@/lib/list";
import { ADJUSTMENTS_PATH } from "@/lib/stock-adjustments";
import { canMoveStock } from "@/lib/transfers";
import { useBranchNotice } from "./branch-notice";

type Row = Adjustment & { branchName: string };

const columnsOf = (allBranches: boolean): Column<Row>[] => [
  {
    header: "Ajuste",
    cell: ({ id, number }) => (
      <Link
        href={`${ADJUSTMENTS_PATH}/${id}`}
        aria-label={`Ajuste ${number}`}
        className="inline-flex min-h-9 items-center font-medium text-primary tabular-nums underline-offset-4 hover:underline"
      >
        {number}
      </Link>
    ),
    excel: ({ number }) => number,
    width: 10,
  },
  {
    header: "Fecha y hora",
    cell: ({ createdAt }) => <span className="tabular-nums">{formatLimaDateTime(createdAt)}</span>,
    excel: ({ createdAt }) => ({ type: "date", value: toLimaExcelSerial(createdAt) }),
    width: 18,
  },
  ...(allBranches ? [branchColumn<Row>()] : []),
  {
    header: "Almacén",
    cell: ({ warehouse }) => warehouse.name,
    excel: ({ warehouse }) => warehouse.name,
    width: 24,
  },
  {
    header: "Motivo",
    cell: ({ reason }) => <span className="line-clamp-2 whitespace-normal">{reason}</span>,
    excel: ({ reason }) => reason,
    width: 50,
    className: "w-full min-w-56",
  },
];

/** What was taken out or put in by hand: breakages, losses, what was found. */
export function AdjustmentList() {
  const { api, session, company, branch, branches, branchFilter, allBranches, readOnly } = useWorkspace();
  const notice = useBranchNotice();
  const columns = useMemo(() => columnsOf(allBranches), [allBranches]);
  const fetchPage = useCallback(
    async (query: ListQuery) => {
      const { adjustments, total } = await parseResponse(
        api["stock-adjustments"].$get({ query: { ...query, ...branchFilter } }),
      );
      const nameOf = (id: string) => branches.find((row) => row.id === id)?.name ?? "Sucursal cerrada";
      return { rows: adjustments.map((row) => ({ ...row, branchName: nameOf(row.branchId) })), total };
    },
    [api, branchFilter, branches],
  );
  const mayAdd = company !== null && canMoveStock(session.roles);
  const add =
    mayAdd && !readOnly ? (
      <Link href={`${ADJUSTMENTS_PATH}/new`} className={buttonVariants({ size: "lg" })}>
        <PlusIcon /> Nuevo ajuste
      </Link>
    ) : null;
  return (
    <>
      <PageHeader
        title="Ajustes"
        description="Lo que se rompió, se perdió o apareció, con su motivo."
        actions={add ?? (mayAdd && branchFilter ? <p className="text-muted-foreground text-sm">{readOnly}</p> : null)}
      />
      {notice ?? (
        <DataList
          queryKey={["stock-adjustments", branchFilter?.branchId ?? "all"]}
          fetchPage={fetchPage}
          columns={columns}
          rowKey={({ id }) => id}
          exportName={`ajustes ${branch?.name ?? "todas las sucursales"}`}
          empty={{
            title: branch ? `Todavía no hay ajustes en ${branch.name}` : "Todavía no hay ajustes",
            description: "Registra uno cuando algo se rompa, se pierda o aparezca.",
          }}
        />
      )}
    </>
  );
}
