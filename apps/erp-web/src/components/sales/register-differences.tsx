"use client";

import { useQuery } from "@tanstack/react-query";
import type { RegisterSaleDay, RegisterSaleDifferencesResponse } from "@ticketya/erp-api/schemas/register-sales";
import { formatLimaDateTime, toLimaExcelSerial } from "@ticketya/shared";
import Link from "next/link";
import { useCallback, useMemo } from "react";
import { EmptyState, Notice } from "@/components/common";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Badge } from "@/components/ui/badge";
import { formatMoney } from "@/lib/amounts";
import { parseResponse } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import type { Column, ListQuery } from "@/lib/list";
import {
  countDifferent,
  DIFFERENCES_PATH,
  describeDay,
  describeDifference,
  nameDifferent,
  nameInProgress,
} from "@/lib/register-sale-differences";
import { REGISTER_SALES_PATH, saleNumber } from "@/lib/register-sales";

const link = "text-primary underline-offset-4 hover:underline";
/** More would not be read here: something is wrong with all of them. */
const MAX_SHOWN = 50;

const sideColumns = (name: string, of: (day: RegisterSaleDay) => RegisterSaleDay["erp"]): Column<RegisterSaleDay>[] => [
  {
    header: name,
    cell: (day) => (
      <>
        <span className="block font-medium tabular-nums">{formatMoney(of(day).total, "PEN")}</span>
        <span className="text-muted-foreground tabular-nums">
          {of(day).sales} {of(day).sales === 1 ? "venta" : "ventas"}
        </span>
      </>
    ),
    excel: (day) => ({ type: "decimal", value: of(day).total }),
    width: 16,
  },
  { header: `Ventas en ${name}`, excel: (day) => of(day).sales, width: 18 },
];

const COLUMNS: Column<RegisterSaleDay>[] = [
  {
    header: "Día",
    cell: ({ day }) => <span className="font-medium tabular-nums">{formatDate(day)}</span>,
    excel: ({ day }) => ({ type: "date", value: toLimaExcelSerial(`${day}T00:00:00-05:00`) }),
    width: 14,
  },
  ...sideColumns("TicketYa", ({ registers }) => registers),
  ...sideColumns("ERP", ({ erp }) => erp),
  {
    header: "Resultado",
    cell: (day) => (
      <Badge variant={day.differences > 0 ? "destructive" : day.inProgress > 0 ? "outline" : "secondary"}>
        {describeDay(day)}
      </Badge>
    ),
    excel: describeDay,
    width: 24,
  },
];

/** The daily check: each sale of a register must be the same in TicketYa and in the ERP. */
export function RegisterDifferences() {
  const { api, company, branches, branchFilter, allBranches } = useWorkspace();
  const branchId = branchFilter?.branchId;
  const names = useMemo(
    () => (allBranches ? new Map(branches.map(({ id, name }) => [id, name])) : null),
    [allBranches, branches],
  );
  const fetchPage = useCallback(
    async ({ from, to, page, pageSize }: ListQuery) => {
      const query = { ...(from && { from }), ...(to && { to }), ...(branchId && { branchId }) };
      const answer = await parseResponse(api["register-sales"].differences.$get({ query }));
      const { days, withoutBranch } = answer;
      const start = (Number(page) - 1) * Number(pageSize);
      return {
        rows: days.slice(start, start + Number(pageSize)),
        total: days.length,
        notice: <OfNoBranch sales={withoutBranch} />,
        summary: <Differences {...answer} names={names} />,
      };
    },
    [api, branchId, names],
  );
  if (!company) return <EmptyState title="Primero registra tu empresa" />;
  if (!branchFilter) return <EmptyState title="Elige una sucursal" />;
  return (
    <DataList
      queryKey={["register-sale-differences", branchId ?? "all"]}
      fetchPage={fetchPage}
      columns={COLUMNS}
      rowKey={({ day }) => day}
      dates
      exportName="cuadre con las cajas"
      empty={{
        title: "Sin ventas en los últimos 7 días",
        description: "Elige otras fechas para comparar las ventas de tus cajas.",
      }}
    />
  );
}

function Differences({
  from,
  to,
  days,
  differences,
  names,
}: RegisterSaleDifferencesResponse & {
  /** Of the branches, when the sales of several are together. */
  names: ReadonlyMap<string, string> | null;
}) {
  const range = `Del ${formatDate(from)} al ${formatDate(to)}.`;
  const inProgress = days.reduce((sales, day) => sales + day.inProgress, 0);
  if (differences.length === 0) {
    return (
      <div className="mb-4 grid gap-1">
        {inProgress === 0 ? (
          <p className="font-medium text-success">Todas las ventas coinciden.</p>
        ) : (
          <p className="font-medium">
            Por ahora no hay diferencias. Tienes {nameInProgress(inProgress)}: su envío o su anulación todavía no
            termina.
          </p>
        )}
        <p className="text-muted-foreground text-sm">{range}</p>
      </div>
    );
  }
  return (
    <section aria-labelledby="differences" className="mb-4 rounded-xl border bg-card p-4 shadow-sm md:p-6">
      <h2 id="differences" className="font-semibold text-lg">
        {nameDifferent(countDifferent(differences))}
      </h2>
      <p className="text-muted-foreground text-sm">{range}</p>
      <ul className="mt-2 divide-y">
        {differences.slice(0, MAX_SHOWN).map((row) => {
          const { title, help } = describeDifference(row);
          const place = [row.store.name, row.branchId && names?.get(row.branchId)].filter(Boolean).join(" · ");
          return (
            <li key={`${row.saleNoteId} ${row.kind}`} className="grid gap-1 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {row.registerSaleId ? (
                  <Link
                    href={`${REGISTER_SALES_PATH}/${row.registerSaleId}`}
                    className={`py-1 font-medium tabular-nums ${link}`}
                  >
                    {saleNumber(row)}
                  </Link>
                ) : (
                  <span className="py-1 font-medium tabular-nums">{saleNumber(row)}</span>
                )}
                <span className="tabular-nums">{formatMoney(row.registerTotal ?? row.erpTotal ?? "0", "PEN")}</span>
                <span className="text-muted-foreground">
                  {row.soldAt ? `${formatLimaDateTime(row.soldAt)} · ` : null}
                  {place}
                </span>
              </div>
              <span className="font-medium">{title}</span>
              <span className="text-muted-foreground">{help}</span>
            </li>
          );
        })}
      </ul>
      {differences.length > MAX_SHOWN ? (
        <p className="mt-2 text-muted-foreground text-sm">Aquí ves las {MAX_SHOWN} más recientes.</p>
      ) : null}
    </section>
  );
}

/** With a branch chosen they are in none, and nobody would know of them. */
function OfNoBranch({ sales }: { sales: number }) {
  const { session } = useWorkspace();
  if (sales === 0) return null;
  const isOwner = session.roles.includes("owner");
  return (
    <Notice title={`${nameDifferent(sales)}, de tiendas sin sucursal`}>
      <p>
        {isOwner ? "Enlaza la tienda con una sucursal" : "Pídele al dueño que enlace la tienda con una sucursal"} para
        ver aquí qué pasó.
      </p>
      {isOwner ? (
        <Link href="/settings/branches" className={`mt-2 inline-block ${link}`}>
          Enlazar la tienda
        </Link>
      ) : null}
    </Notice>
  );
}

/** In the list of register sales, so that nobody has to remember to look at the check. */
export function DifferencesNotice() {
  const { api, company, branchFilter } = useWorkspace();
  const branchId = branchFilter?.branchId;
  const { data } = useQuery({
    queryKey: ["register-sale-differences-notice", branchId ?? "all"],
    queryFn: () => parseResponse(api["register-sales"].differences.$get({ query: { ...(branchId && { branchId }) } })),
    enabled: company !== null && branchFilter !== null,
    // It asks TicketYa too: not each time they come back to the window.
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
  // When it fails, the page of the check says why.
  const sales = countDifferent(data?.differences ?? []);
  return (
    <>
      <OfNoBranch sales={data?.withoutBranch ?? 0} />
      {sales > 0 ? (
        <Notice title={`${nameDifferent(sales)} con TicketYa`}>
          <p>De los últimos 7 días.</p>
          <Link href={DIFFERENCES_PATH} className={`mt-2 inline-block ${link}`}>
            Ver qué pasó
          </Link>
        </Notice>
      ) : null}
    </>
  );
}
