"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { RegisterSaleSummary } from "@ticketya/erp-api/schemas/register-sales";
import { branchScope } from "@ticketya/erp-api/session";
import { formatLimaDateTime, toLimaExcelSerial } from "@ticketya/shared";
import Link from "next/link";
import { useCallback, useMemo } from "react";
import { EmptyState, Notice, PageHeader } from "@/components/common";
import { placesQuery } from "@/components/inventory/places";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { buttonVariants } from "@/components/ui/button";
import { formatMoney } from "@/lib/amounts";
import { parseResponse } from "@/lib/api";
import { NO_BRANCH } from "@/lib/branches";
import { documentNumber } from "@/lib/document-status";
import type { Column, ListQuery } from "@/lib/list";
import { DIFFERENCES_PATH } from "@/lib/register-sale-differences";
import {
  describeStatus,
  REGISTER_SALE_STATUSES,
  REGISTER_SALES_PATH,
  requestedName,
  saleNumber,
  toNumberFilter,
  toneOf,
} from "@/lib/register-sales";
import { DOCUMENT_TYPES } from "@/lib/sales-document";
import { cn } from "@/lib/utils";
import { DifferencesNotice } from "./register-differences";
import { SalesTabs } from "./sales-tabs";
import { ToneBadge } from "./status-badge";

const TODO = { document: "Comprobante por emitir", items: "Ítems por revisar" };
const link = "text-primary underline-offset-4 hover:underline";

const columnsOf = (branches: Readonly<Record<string, string>> | null): Column<RegisterSaleSummary>[] => {
  const branchOf = ({ branchId }: RegisterSaleSummary) => (branchId ? (branches?.[branchId] ?? "—") : "Sin sucursal");
  const document = (row: RegisterSaleSummary) => (row.document ? documentNumber(row.document) : "");
  return [
    {
      header: "Fecha y hora",
      cell: ({ soldAt }) => (
        <span className="block w-min whitespace-normal tabular-nums">{soldAt ? formatLimaDateTime(soldAt) : "—"}</span>
      ),
      excel: ({ soldAt }) => (soldAt ? { type: "date", value: toLimaExcelSerial(soldAt) } : null),
      width: 18,
    },
    {
      header: "Nota de venta",
      cell: (row) => (
        <>
          <Link href={`${REGISTER_SALES_PATH}/${row.id}`} className={cn("font-medium tabular-nums", link)}>
            {saleNumber(row)}
          </Link>
          <span className="line-clamp-2 whitespace-normal text-muted-foreground">
            {row.store.name}
            {branches && row.branchId ? ` · ${branchOf(row)}` : null}
          </span>
        </>
      ),
      excel: saleNumber,
      width: 16,
      className: "min-w-36",
    },
    { header: "Tienda", excel: ({ store }) => store.name, width: 24 },
    ...(branches ? [{ header: "Sucursal", excel: branchOf, width: 24 }] : []),
    {
      header: "Total",
      cell: ({ total, status }) => (
        <span className={cn("font-medium tabular-nums", status === "voided" && "text-muted-foreground line-through")}>
          {total ? formatMoney(total, "PEN") : "—"}
        </span>
      ),
      excel: ({ total }) => (total ? { type: "decimal", value: total } : null),
      width: 14,
      className: "text-right",
    },
    {
      header: "Comprobante",
      cell: (row) =>
        row.document ? (
          <>
            <Link href={`/sales/${row.document.id}`} className={cn("tabular-nums", link)}>
              {documentNumber(row.document)}
            </Link>
            <span className="block text-muted-foreground">{DOCUMENT_TYPES[row.document.type]}</span>
          </>
        ) : (
          <span className="text-muted-foreground">
            {row.requestedDocument ? `Pidió ${requestedName(row).toLowerCase()}` : "No pidió"}
          </span>
        ),
      excel: document,
      width: 16,
    },
    { header: "Pidió", excel: requestedName, width: 12 },
    {
      header: "Estado",
      cell: (row) => (
        <>
          <ToneBadge tone={toneOf(row)}>{describeStatus(row)}</ToneBadge>
          {row.documentProblem ? (
            <span className="mt-1 block whitespace-normal text-muted-foreground">{row.documentProblem.message}</span>
          ) : null}
          {row.needsReview ? (
            <span className="mt-1 block whitespace-normal text-warning">Tiene ítems por revisar</span>
          ) : null}
        </>
      ),
      excel: describeStatus,
      width: 24,
      className: "w-full min-w-40",
    },
    { header: "Motivo", excel: ({ documentProblem }) => documentProblem?.message ?? "", width: 48 },
    { header: "Ítems por revisar", excel: ({ needsReview }) => (needsReview ? "Sí" : "No"), width: 16 },
  ];
};

/** What the registers sold, and what is left to do with each sale. */
export function RegisterSales() {
  return (
    <>
      <SalesTabs />
      <PageHeader
        title="Ventas de cajas"
        description="Lo que venden tus cajas de TicketYa. Su stock se descuenta solo, y también se emite el comprobante que pidió el cliente."
        actions={
          <Link
            href={DIFFERENCES_PATH}
            className={buttonVariants({ variant: "outline", size: "lg", className: "h-11 lg:h-9" })}
          >
            Cuadre con las cajas
          </Link>
        }
      />
      <SalesList />
    </>
  );
}

function SalesList() {
  const { api, company, branches, branch, branchFilter, allBranches } = useWorkspace();
  const queryClient = useQueryClient();
  // With the closed ones, whose sales are still here.
  const places = useQuery({ ...placesQuery(api), enabled: allBranches });
  const columns = useMemo(
    () => columnsOf(allBranches ? namesOf(places.data?.branches ?? branches) : null),
    [allBranches, places.data, branches],
  );
  const fetchPage = useCallback(
    async ({ q, todo, ...query }: ListQuery) => {
      const number = q ? toNumberFilter(q) : undefined;
      // The API would refuse it, and there is nothing like that.
      if (number === null) return { rows: [], total: 0 };
      const { sales, total } = await parseResponse(
        api["register-sales"].$get({
          query: {
            ...(query as object),
            // The waiting ones have no branch, and the filter would hide them.
            ...(query.status === "waiting" ? {} : branchFilter),
            ...(number && { number }),
            ...(todo === "document" && { awaitingDocument: "true" as const }),
            ...(todo === "items" && { needsReview: "true" as const }),
          },
        }),
      );
      return { rows: sales, total };
    },
    [api, branchFilter],
  );
  const excelColumns = useCallback(
    () =>
      columnsOf(
        allBranches ? namesOf(queryClient.getQueryData(placesQuery(api).queryKey)?.branches ?? branches) : null,
      ),
    [api, queryClient, branches, allBranches],
  );
  if (!company) {
    return <EmptyState title="Todavía no hay ventas" description="Primero registra tu empresa en Configuración." />;
  }
  if (!branchFilter) {
    return branches.length === 0 ? (
      <EmptyState title="No hay sucursales para ver" description={NO_BRANCH} />
    ) : (
      <EmptyState title="Elige una sucursal" description="Aquí verás las ventas de sus cajas." />
    );
  }
  return (
    <div className="grid gap-4">
      <WithoutBranch />
      <DifferencesNotice />
      <DataList
        queryKey={["register-sales", branchFilter.branchId ?? "all"]}
        fetchPage={fetchPage}
        columns={columns}
        rowKey={({ id }) => id}
        search="Buscar nota de venta, como NV01-123"
        selects={{
          status: { label: "Estado", options: REGISTER_SALE_STATUSES },
          todo: { label: "Por resolver", options: TODO },
        }}
        dates
        excelColumns={excelColumns}
        exportName={`ventas de cajas ${branch?.name ?? "todas las sucursales"}`}
        empty={{ title: "Todavía no hay ventas", description: "Aquí verás las ventas de tus cajas de TicketYa." }}
      />
    </div>
  );
}

const namesOf = (branches: readonly { id: string; name: string }[]) =>
  Object.fromEntries(branches.map(({ id, name }) => [id, name]));

/** Sales of stores that are not linked to a branch: in no branch anyone would see them, and their stock did not leave. */
function WithoutBranch() {
  const { api, session } = useWorkspace();
  const seesThem = branchScope(session).read === "all";
  const { data } = useQuery({
    queryKey: ["register-sales-waiting"],
    queryFn: () => parseResponse(api["register-sales"].$get({ query: { status: "waiting", pageSize: "1" } })),
    enabled: seesThem,
  });
  if (!data?.total) return null;
  const several = data.total > 1;
  const isOwner = session.roles.includes("owner");
  return (
    <Notice title={several ? `${data.total} ventas no tienen sucursal` : "Una venta no tiene sucursal"}>
      <p>
        {several
          ? "Son de tiendas que no están enlazadas con una sucursal, y todavía no descuentan stock."
          : `Es de «${data.sales[0]?.store.name}», que no está enlazada con una sucursal, y todavía no descuenta stock.`}{" "}
        {isOwner ? "Enlaza la tienda y se descuenta solo." : "Pídele al dueño que la enlace y se descuenta solo."}
      </p>
      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {isOwner ? (
          <Link href="/settings/branches" className={link}>
            Enlazar la tienda
          </Link>
        ) : null}
        <Link href={`${REGISTER_SALES_PATH}?status=waiting`} className={link}>
          {several ? "Ver las ventas" : "Ver la venta"}
        </Link>
      </p>
    </Notice>
  );
}
