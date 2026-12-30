"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DespatchGuideSummary } from "@ticketya/erp-api/schemas/despatch-guides";
import { formatLimaDateTime, toLimaExcelSerial } from "@ticketya/shared";
import Link from "next/link";
import { useCallback, useMemo } from "react";
import { PageHeader } from "@/components/common";
import { useBranchNotice } from "@/components/inventory/branch-notice";
import { placesQuery } from "@/components/inventory/places";
import { DataList } from "@/components/list/data-list";
import { StatusBadge } from "@/components/sales/status-badge";
import { useWorkspace } from "@/components/shell/workspace";
import { buttonVariants } from "@/components/ui/button";
import { parseResponse } from "@/lib/api";
import { excelDate, formatDate } from "@/lib/dates";
import { canIssueGuides, NEW_GUIDE_PATH, TRANSPORT_PATH } from "@/lib/despatch-guides";
import { DOCUMENT_STATUSES, documentNumber } from "@/lib/document-status";
import { describeGuideReason } from "@/lib/guides";
import type { Column, ListQuery } from "@/lib/list";
import { DOC_TYPES } from "@/lib/parties";
import { cn } from "@/lib/utils";

const LINK = "text-primary tabular-nums underline-offset-4 hover:underline";

/** `branches`: their names, only while seeing all of them. */
const columnsOf = (branches: Readonly<Record<string, string>> | null): Column<DespatchGuideSummary>[] => {
  const branchOf = ({ branchId }: DespatchGuideSummary) => branches?.[branchId] ?? "—";
  return [
    {
      header: "Guía",
      cell: (row) => (
        <>
          <Link href={`/despatch-guides/${row.id}`} className={`font-medium ${LINK}`}>
            {documentNumber(row)}
          </Link>
          <span className="block text-muted-foreground tabular-nums">{formatLimaDateTime(row.issuedAt)}</span>
        </>
      ),
      excel: documentNumber,
      width: 16,
    },
    { header: "Emitida", excel: ({ issuedAt }) => ({ type: "date", value: toLimaExcelSerial(issuedAt) }), width: 18 },
    {
      header: "Destinatario",
      cell: ({ recipient }) => (
        <>
          <span className="line-clamp-2 whitespace-normal">{recipient.name}</span>
          <span className="block text-muted-foreground tabular-nums">
            {DOC_TYPES[recipient.docType]} {recipient.docNumber}
          </span>
        </>
      ),
      excel: ({ recipient }) => recipient.name,
      width: 40,
      className: "w-full min-w-44",
    },
    { header: "Documento del destinatario", excel: ({ recipient }) => recipient.docNumber, width: 26 },
    {
      header: "Motivo",
      cell: (row) => (
        <>
          {row.transfer ? (
            <Link href={`/inventory/transfers/${row.transfer.id}`} className={LINK}>
              {describeGuideReason(row)}
            </Link>
          ) : (
            <span className="line-clamp-2 min-w-28 whitespace-normal">{describeGuideReason(row)}</span>
          )}
          {row.salesDocument ? (
            <Link href={`/sales/${row.salesDocument.id}`} className={`block ${LINK}`}>
              {documentNumber(row.salesDocument)}
            </Link>
          ) : null}
        </>
      ),
      excel: describeGuideReason,
      width: 30,
    },
    {
      header: "Comprobante",
      excel: ({ salesDocument }) => (salesDocument ? documentNumber(salesDocument) : ""),
      width: 16,
    },
    {
      header: "Fecha del traslado",
      cell: ({ transportDate }) => <span className="tabular-nums">{formatDate(transportDate)}</span>,
      excel: ({ transportDate }) => excelDate(transportDate),
      width: 18,
    },
    {
      header: "SUNAT",
      cell: ({ status }) => <StatusBadge status={status} />,
      excel: ({ status }) => DOCUMENT_STATUSES[status],
      width: 24,
    },
    ...(branches ? [{ header: "Sucursal", cell: branchOf, excel: branchOf, width: 24 }] : []),
  ];
};

export function GuideList() {
  const { api, session, branches, branch, branchFilter, allBranches } = useWorkspace();
  const notice = useBranchNotice("Todavía no hay guías", "Aquí verás las guías que salen de ella.");
  const queryClient = useQueryClient();
  // With the closed ones, whose guides are still here.
  const places = useQuery({ ...placesQuery(api), enabled: allBranches });
  const columns = useMemo(() => {
    const names = (places.data?.branches ?? branches).map(({ id, name }) => [id, name]);
    return columnsOf(allBranches ? Object.fromEntries(names) : null);
  }, [allBranches, places.data, branches]);
  // Those of now: the names may have arrived after the button was drawn.
  const excelColumns = useCallback(() => {
    const known = queryClient.getQueryData(placesQuery(api).queryKey)?.branches ?? branches;
    return columnsOf(allBranches ? Object.fromEntries(known.map(({ id, name }) => [id, name])) : null);
  }, [api, queryClient, branches, allBranches]);
  const fetchPage = useCallback(
    async (query: ListQuery) => {
      const { guides, total } = await parseResponse(
        api["despatch-guides"].search.$post({
          // The API checks the filters, which come from the address.
          json: { ...(query as object), ...branchFilter } as Parameters<
            (typeof api)["despatch-guides"]["search"]["$post"]
          >[0]["json"],
        }),
      );
      return { rows: guides, total };
    },
    [api, branchFilter],
  );
  return (
    <>
      <PageHeader
        title="Guías"
        description="Guías de remisión de los productos que salen de tus sucursales."
        actions={
          <>
            <Link href={TRANSPORT_PATH} className={cn(buttonVariants({ variant: "outline", size: "lg" }))}>
              Transporte
            </Link>
            {canIssueGuides(session.roles) ? (
              <Link href={NEW_GUIDE_PATH} className={cn(buttonVariants({ size: "lg" }))}>
                Emitir guía
              </Link>
            ) : null}
          </>
        }
      />
      {notice ?? (
        <DataList
          queryKey={["despatch-guides", branchFilter?.branchId ?? "all"]}
          fetchPage={fetchPage}
          columns={columns}
          rowKey={({ id }) => id}
          search="Buscar por número o destinatario"
          selects={{ status: { label: "SUNAT", options: DOCUMENT_STATUSES } }}
          dates
          excelColumns={excelColumns}
          exportName={`guias ${branch?.name ?? "todas las sucursales"}`}
          empty={{ title: "Todavía no hay guías", description: "Aquí verás las guías de remisión que emitas." }}
        />
      )}
    </>
  );
}
