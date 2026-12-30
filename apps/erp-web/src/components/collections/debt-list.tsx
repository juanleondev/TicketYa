"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useCallback } from "react";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { type Currency, formatMoney } from "@/lib/amounts";
import { parseResponse } from "@/lib/api";
import { AGES, CURRENCY_NAMES, type Debtor, statementPath } from "@/lib/collections";
import { excelDate, formatDate } from "@/lib/dates";
import type { Column, ListQuery } from "@/lib/list";
import { cn } from "@/lib/utils";
import { useCollectionsNotice, useDebtPlace } from "./collections-notice";

function Money({ amount, currency, className }: { amount: string; currency: Currency; className?: string }) {
  const nothing = Number(amount) === 0;
  return (
    <span className={cn("tabular-nums", nothing ? "text-muted-foreground" : className)}>
      {nothing ? "—" : formatMoney(amount, currency)}
    </span>
  );
}

const money = (header: string, field: keyof typeof AGES | "overdue" | "total", className?: string): Column<Debtor> => ({
  header,
  cell: (row) => <Money amount={row[field]} currency={row.currency} className={className} />,
  excel: (row) => ({ type: "decimal", value: row[field] }),
  width: 16,
  className: "text-right",
});

const COLUMNS: Column<Debtor>[] = [
  {
    header: "Cliente",
    cell: ({ customer }) => (
      <>
        <Link
          href={statementPath(customer.id)}
          className="line-clamp-2 whitespace-normal font-medium text-primary underline-offset-4 hover:underline"
        >
          {customer.name}
        </Link>
        <span className="block text-muted-foreground tabular-nums">{customer.docNumber}</span>
      </>
    ),
    excel: ({ customer }) => customer.name,
    width: 40,
    className: "w-full max-w-0 min-w-48",
  },
  { header: "Documento", excel: ({ customer }) => customer.docNumber, width: 14 },
  { header: "Moneda", excel: ({ currency }) => CURRENCY_NAMES[currency], width: 10 },
  {
    header: "Vence desde",
    cell: ({ oldestDueDate }) => <span className="tabular-nums">{formatDate(oldestDueDate)}</span>,
    excel: ({ oldestDueDate }) => excelDate(oldestDueDate),
    width: 14,
  },
  ...Object.entries(AGES).map(([field, header]) =>
    money(header, field as keyof typeof AGES, field === "notDue" ? undefined : "text-destructive"),
  ),
  { ...money("Vencido", "overdue"), cell: undefined },
  money("Debe", "total", "font-medium"),
];

/** Who owes, in the branch or in all of them. */
export function DebtList() {
  const { api, branch: current } = useWorkspace();
  const { place, branchFilter } = useDebtPlace();
  const branch = place === "all" ? null : current;
  const notice = useCollectionsNotice();
  const fetchPage = useCallback(
    async ({ status, currency, ...query }: ListQuery) => {
      const { debtors, total } = await parseResponse(
        api.receivables.aging.$get({
          query: {
            ...{ ...query, ...branchFilter },
            status: status as "overdue" | undefined,
            currency: currency as Currency | undefined,
          },
        }),
      );
      return { rows: debtors, total };
    },
    [api, branchFilter],
  );
  if (notice) return notice;
  return (
    <div className="grid gap-6">
      <Totals />
      <DataList
        queryKey={["debts", place]}
        fetchPage={fetchPage}
        columns={COLUMNS}
        rowKey={({ customer, currency }) => `${customer.id} ${currency}`}
        selects={{
          status: { label: "Deudas", options: { overdue: "Solo vencidas" }, all: "Todas" },
          currency: { label: "Moneda", options: CURRENCY_NAMES, all: "Todas" },
        }}
        exportName={`cobranzas ${branch?.name ?? "todas las sucursales"}`.toLowerCase()}
        empty={{
          title: branch ? `Nadie debe nada en ${branch.name}` : "Nadie debe nada",
          description: "Aquí verás a los clientes que te compran al crédito.",
        }}
      />
    </div>
  );
}

/** Of everyone, whatever the list filters. */
function Totals() {
  const { api } = useWorkspace();
  const { place, branchFilter } = useDebtPlace();
  const { data, isError, refetch } = useQuery({
    queryKey: ["list", "debt-totals", place],
    queryFn: () => parseResponse(api.receivables.aging.$get({ query: { ...branchFilter, pageSize: "1" } })),
  });
  if (isError) {
    return (
      <p role="alert" className="text-destructive text-sm">
        No se pudieron cargar los totales.{" "}
        <button type="button" className="font-medium underline underline-offset-3" onClick={() => refetch()}>
          Volver a cargarlos
        </button>
      </p>
    );
  }
  if (!data || data.totals.length === 0) return null;
  return (
    <section aria-label="Totales" className="grid gap-3 sm:grid-cols-2">
      {data.totals.map(({ currency, total, overdue }) => (
        <dl key={currency} className="flex flex-wrap gap-x-10 gap-y-2 rounded-xl border bg-card p-4 shadow-sm">
          <div>
            <dt className="text-muted-foreground text-sm">Por cobrar en {CURRENCY_NAMES[currency].toLowerCase()}</dt>
            <dd className="font-semibold text-2xl text-primary tabular-nums">{formatMoney(total, currency)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-sm">Vencido</dt>
            <dd className={cn("font-semibold text-2xl tabular-nums", Number(overdue) > 0 && "text-destructive")}>
              {formatMoney(overdue, currency)}
            </dd>
          </div>
        </dl>
      ))}
    </section>
  );
}
