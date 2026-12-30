"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SalesDocumentSummary, SalesDocumentsResponse } from "@ticketya/erp-api/schemas/sales-documents";
import { formatLimaDateTime, toLimaExcelSerial } from "@ticketya/shared";
import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useMemo } from "react";
import { EmptyState, PageHeader } from "@/components/common";
import { placesQuery } from "@/components/inventory/places";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { buttonVariants } from "@/components/ui/button";
import { formatMoney } from "@/lib/amounts";
import { parseResponse } from "@/lib/api";
import { NO_BRANCH } from "@/lib/branches";
import { formatDate } from "@/lib/dates";
import { DOCUMENT_STATUSES, documentNumber, isInvalid, paymentStatus } from "@/lib/document-status";
import type { Column, ListQuery } from "@/lib/list";
import { DOC_TYPES } from "@/lib/parties";
import { CONDITIONS } from "@/lib/payment";
import { ALL_DOCUMENT_TYPES, canIssue } from "@/lib/sales-document";
import { cn } from "@/lib/utils";
import { SalesTabs } from "./sales-tabs";
import { StatusBadge } from "./status-badge";
import { useIssuing } from "./use-issuing";
import { nameOfUser, USER_NAMES, useUserNames } from "./user-names";

const PAYMENT_FILTER = { true: "Por cobrar", false: "Pagados" };

const columnsOf = (
  users: Readonly<Record<string, string>>,
  branches: Readonly<Record<string, string>> | null,
): Column<SalesDocumentSummary>[] => {
  const decimal = (value: string) => ({ type: "decimal", value }) as const;
  /** What a credit note takes off, so that a column adds up to the totals. */
  const signed = ({ credits }: SalesDocumentSummary, value: string) =>
    credits && Number(value) !== 0 ? `-${value}` : value;
  const seller = ({ issuedBy }: SalesDocumentSummary) => nameOfUser(users, issuedBy);
  const branchOf = ({ branchId }: SalesDocumentSummary) => branches?.[branchId] ?? "—";
  return [
    {
      header: "Fecha y hora",
      cell: ({ issuedAt }) => (
        <span className="block w-min whitespace-normal tabular-nums">{formatLimaDateTime(issuedAt)}</span>
      ),
      excel: ({ issuedAt }) => ({ type: "date", value: toLimaExcelSerial(issuedAt) }),
      width: 18,
    },
    {
      header: "Comprobante",
      cell: (row) => (
        <>
          <Link
            href={`/sales/${row.id}`}
            className="font-medium text-primary tabular-nums underline-offset-4 hover:underline"
          >
            {documentNumber(row)}
          </Link>
          <span className="block text-muted-foreground">
            {row.credits ? "Nota de crédito" : ALL_DOCUMENT_TYPES[row.type]}
          </span>
        </>
      ),
      excel: documentNumber,
      width: 16,
    },
    { header: "Tipo", excel: ({ type }) => ALL_DOCUMENT_TYPES[type], width: 26 },
    {
      header: "Cliente",
      cell: ({ customer }) =>
        customer ? (
          <>
            <span className="line-clamp-2 whitespace-normal">{customer.name}</span>
            <span className="block text-muted-foreground tabular-nums">
              {DOC_TYPES[customer.docType]} {customer.docNumber}
            </span>
          </>
        ) : (
          <span className="text-muted-foreground">Sin datos</span>
        ),
      excel: ({ customer }) => customer?.name ?? "",
      width: 40,
      className: "w-full min-w-44",
    },
    { header: "Documento del cliente", excel: ({ customer }) => customer?.docNumber ?? "", width: 22 },
    {
      header: "Total",
      cell: (row) => (
        <span className={cn("font-medium tabular-nums", isInvalid(row.status) && "text-muted-foreground line-through")}>
          {formatMoney(signed(row, row.total), row.currency)}
        </span>
      ),
      excel: (row) => decimal(signed(row, row.total)),
      width: 14,
      className: "text-right",
    },
    {
      header: "Pago",
      cell: (row) => (
        <>
          {paymentStatus(row)}
          {row.payment?.nextDueDate ? (
            <span className="block text-muted-foreground">Vence {formatDate(row.payment.nextDueDate)}</span>
          ) : null}
        </>
      ),
      excel: paymentStatus,
      width: 16,
    },
    {
      header: "SUNAT",
      cell: ({ status }) => <StatusBadge status={status} />,
      excel: ({ status }) => DOCUMENT_STATUSES[status],
      width: 24,
    },
    {
      header: "Vendedor",
      cell: (row) => (
        <>
          {seller(row)}
          {branches ? <span className="block text-muted-foreground">{branchOf(row)}</span> : null}
        </>
      ),
      excel: seller,
      width: 24,
    },
    ...(branches ? [{ header: "Sucursal", excel: branchOf, width: 24 }] : []),
    { header: "Condición", excel: ({ payment }) => (payment ? CONDITIONS[payment.condition] : ""), width: 14 },
    { header: "Moneda", excel: ({ currency }) => currency, width: 10 },
    { header: "Gravado", excel: (row) => decimal(signed(row, row.taxed)), width: 14 },
    { header: "Exonerado", excel: (row) => decimal(signed(row, row.exempt)), width: 14 },
    { header: "Inafecto", excel: (row) => decimal(signed(row, row.unaffected)), width: 14 },
    { header: "IGV", excel: (row) => decimal(signed(row, row.igv)), width: 14 },
    { header: "Saldo", excel: ({ payment }) => (payment ? decimal(payment.balance) : null), width: 14 },
  ];
};

export function SalesHome() {
  const { session } = useWorkspace();
  const { issued, seen, startAnother } = useIssuing();
  return (
    <>
      <SalesTabs />
      <PageHeader
        title="Ventas"
        description="Facturas, boletas y notas de crédito emitidas."
        actions={
          canIssue(session.roles) ? (
            <Link
              href="/sales/new"
              className={buttonVariants({ size: "lg", className: "h-11 lg:h-9" })}
              // The last one that was issued, unless nobody saw it yet.
              onClick={() => (issued && seen ? startAnother() : undefined)}
            >
              <PlusIcon /> Emitir comprobante
            </Link>
          ) : null
        }
      />
      <SalesList />
    </>
  );
}

function SalesList() {
  const { api, company, branches, branch, branchFilter, allBranches } = useWorkspace();
  const users = useUserNames();
  const queryClient = useQueryClient();
  // With the closed ones, whose documents are still here.
  const places = useQuery({ ...placesQuery(api), enabled: allBranches });
  const columns = useMemo(
    () =>
      columnsOf(
        users,
        allBranches ? Object.fromEntries((places.data?.branches ?? branches).map(({ id, name }) => [id, name])) : null,
      ),
    [users, allBranches, places.data, branches],
  );
  const fetchPage = useCallback(
    async (query: ListQuery) => {
      const { documents, total, totals } = await parseResponse(
        api["sales-documents"].search.$post({
          // The API checks the filters, which come from the address.
          json: { ...(query as object), ...branchFilter } as Parameters<
            (typeof api)["sales-documents"]["search"]["$post"]
          >[0]["json"],
        }),
      );
      return { rows: documents, total, summary: <Totals totals={totals} /> };
    },
    [api, branchFilter],
  );
  // Those of now: the names may have arrived after the button was drawn.
  const excelColumns = useCallback(() => {
    const names = queryClient.getQueryData<typeof users>(USER_NAMES) ?? users;
    const known = queryClient.getQueryData(placesQuery(api).queryKey)?.branches ?? branches;
    return columnsOf(names, allBranches ? Object.fromEntries(known.map(({ id, name }) => [id, name])) : null);
  }, [api, queryClient, users, branches, allBranches]);
  if (!company) {
    return <EmptyState title="Todavía no hay ventas" description="Primero registra tu empresa en Configuración." />;
  }
  if (!branchFilter) {
    return branches.length === 0 ? (
      <EmptyState title="No hay sucursales para ver" description={NO_BRANCH} />
    ) : (
      <EmptyState title="Elige una sucursal" description="Aquí verás sus comprobantes." />
    );
  }
  return (
    <DataList
      queryKey={["sales-documents", branchFilter.branchId ?? "all"]}
      fetchPage={fetchPage}
      columns={columns}
      rowKey={({ id }) => id}
      search="Buscar por número o cliente"
      selects={{
        type: { label: "Tipo", options: ALL_DOCUMENT_TYPES },
        status: { label: "SUNAT", options: DOCUMENT_STATUSES },
        unpaid: { label: "Pago", options: PAYMENT_FILTER },
        issuedBy: { label: "Vendedor", options: users },
      }}
      dates
      excelColumns={excelColumns}
      exportName={`ventas ${branch?.name ?? "todas las sucursales"}`}
      empty={{ title: "Todavía no hay ventas", description: "Aquí verás las facturas y boletas que emitas." }}
    />
  );
}

/** Of everything that matches the filters, not only of the page. */
function Totals({ totals }: { totals: SalesDocumentsResponse["totals"] }) {
  if (totals.length === 0) return null;
  return (
    <section aria-label="Totales" className="flex flex-wrap gap-3">
      {totals.map(({ currency, documents, total, balance }) => (
        <dl key={currency} className="flex flex-wrap gap-x-8 gap-y-2 rounded-xl border bg-card px-4 py-3 shadow-xs">
          <div>
            <dt className="text-muted-foreground text-sm">Vendido en {currency === "PEN" ? "soles" : "dólares"}</dt>
            <dd className="font-semibold text-lg tabular-nums">{formatMoney(total, currency)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-sm">Por cobrar</dt>
            <dd className="font-semibold text-lg tabular-nums">{formatMoney(balance, currency)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-sm">Comprobantes válidos</dt>
            <dd className="font-semibold text-lg tabular-nums">{documents.toLocaleString("es-PE")}</dd>
          </div>
        </dl>
      ))}
    </section>
  );
}
