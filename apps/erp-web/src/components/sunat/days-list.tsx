"use client";

import type { SunatDay } from "@ticketya/erp-api/schemas/sunat-attention";
import { toLimaExcelSerial } from "@ticketya/shared";
import { useCallback } from "react";
import { EmptyState } from "@/components/common";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Badge } from "@/components/ui/badge";
import { parseResponse } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import type { Column, ListQuery } from "@/lib/list";
import { cn } from "@/lib/utils";

const count = (header: string, of: (day: SunatDay) => number): Column<SunatDay> => ({
  header,
  cell: (day) => <span className="tabular-nums">{of(day)}</span>,
  excel: of,
  width: 14,
});
const missing = ({ issued, accepted }: SunatDay) => issued - accepted;

const COLUMNS: Column<SunatDay>[] = [
  {
    header: "Día",
    cell: ({ day }) => <span className="font-medium tabular-nums">{formatDate(day)}</span>,
    excel: ({ day }) => ({ type: "date", value: toLimaExcelSerial(`${day}T00:00:00-05:00`) }),
    width: 14,
  },
  count("Emitidos", ({ issued }) => issued),
  count("Aceptados", ({ accepted }) => accepted),
  {
    header: "Diferencia",
    cell: (day) => {
      const left = missing(day);
      if (left === 0) return <Badge variant="secondary">Todo aceptado</Badge>;
      const label = `${left === 1 ? "Falta" : "Faltan"} ${left}`;
      if (day.rejected > 0) return <Badge variant="destructive">{label}</Badge>;
      // Without an answer yet: in its first hour that is normal.
      return <span className={cn("font-medium", day.open > 0 && "text-warning")}>{label}</span>;
    },
    excel: missing,
    width: 14,
  },
  count("Sin respuesta final", ({ open }) => open),
  count("Rechazados", ({ rejected }) => rejected),
  count("Cerrados sin aceptar", ({ closed }) => closed),
];

/** The daily check: every document issued must end up accepted, or have a reason not to. */
export function DaysList() {
  const { api, company, branchFilter } = useWorkspace();
  const branchId = branchFilter?.branchId;
  const fetchPage = useCallback(
    async (query: ListQuery) => {
      const { days, total } = await parseResponse(
        api["sunat-attention"].days.$get({ query: { ...query, ...(branchId && { branchId }) } }),
      );
      return { rows: days, total };
    },
    [api, branchId],
  );
  if (!company) return <EmptyState title="Primero registra tu empresa" />;
  if (!branchFilter) return <EmptyState title="Elige una sucursal" />;
  return (
    <DataList
      queryKey={["sunat-days", branchId ?? "all"]}
      fetchPage={fetchPage}
      columns={COLUMNS}
      rowKey={({ day }) => day}
      dates
      exportName="emitidos y aceptados"
      empty={{ title: "Todavía no emites comprobantes", description: "Aquí verás cada día con ventas facturadas." }}
    />
  );
}
