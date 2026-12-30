"use client";

import { useQuery } from "@tanstack/react-query";
import type { StatementResponse } from "@ticketya/erp-api/schemas/receivables";
import { FileSpreadsheetIcon, PrinterIcon } from "lucide-react";
import { useState } from "react";
import { BackLink, EmptyState, ErrorState, PageHeader } from "@/components/common";
import { DateFilter } from "@/components/list/list-filters";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type Currency, formatMoney } from "@/lib/amounts";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import {
  type Account,
  CURRENCY_NAMES,
  describeEntry,
  explainEntry,
  statementSheets,
  withoutSign,
} from "@/lib/collections";
import { formatDate } from "@/lib/dates";
import { saveXlsx } from "@/lib/files";
import { useCollectionsNotice } from "./collections-notice";

/** What a customer owes and why, to see it, print it or send it. */
export function CustomerStatement({ customerId }: { customerId: string }) {
  const notice = useCollectionsNotice();
  return (
    <>
      <div className="print:hidden">
        <BackLink href="/collections">Cobranzas</BackLink>
      </div>
      {notice ?? <Statement customerId={customerId} />}
    </>
  );
}

function Statement({ customerId }: { customerId: string }) {
  const { api, branchFilter } = useWorkspace();
  const [period, setPeriod] = useState<{ from?: string; to?: string }>({});
  const place = branchFilter?.branchId ?? "all";
  const query = useQuery({
    queryKey: ["statement", customerId.toLowerCase(), place, period],
    queryFn: () => parseResponse(api.receivables.statement.$get({ query: { customerId, ...branchFilter, ...period } })),
    // The dates stay where they are while the new ones load.
    placeholderData: (previous, last) => (last?.queryKey[2] === place ? previous : undefined),
  });
  const debts = useQuery({
    queryKey: ["debt-of", customerId.toLowerCase(), place],
    queryFn: () => parseResponse(api.receivables.aging.$get({ query: { customerId, ...branchFilter } })),
    enabled: query.isSuccess,
  });
  const setDay = (name: "from" | "to") => (day: string) =>
    setPeriod(({ [name]: _, ...others }) => (day ? { ...others, [name]: day } : others));

  const chosen = Object.keys(period).length > 0;
  const status = apiErrorStatus(query.error);
  // 400 without dates: the address was typed or cut, and it is not an id.
  if (status === 404 || (status === 400 && !chosen)) {
    return <EmptyState title="No encontramos este cliente" description="Puede que el enlace esté incompleto." />;
  }
  const shown = query.isError || query.isPlaceholderData ? undefined : query.data;
  return (
    <>
      {shown ? <Heading statement={shown} /> : <PageHeader title="Estado de cuenta" />}
      <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 print:hidden">
        <DateFilter label="Desde" onChange={setDay("from")} />
        <DateFilter label="Hasta" onChange={setDay("to")} />
        <div className="ml-auto flex flex-wrap gap-2">
          <ExportStatement statement={shown} />
          <Button variant="outline" disabled={!shown?.accounts.length} onClick={() => window.print()}>
            <PrinterIcon /> Imprimir o guardar PDF
          </Button>
        </div>
      </div>
      {content()}
    </>
  );

  function content() {
    // Amounts that could not be refreshed may be out of date: say so instead of showing them.
    if (query.isError) return <ErrorState error={query.error} onRetry={query.refetch} />;
    if (!shown) return <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;
    if (shown.accounts.length === 0) {
      return (
        <EmptyState
          title="No hay movimientos en este periodo"
          description="Aquí verás sus compras al crédito y lo que va pagando."
        />
      );
    }
    return (
      <div className="grid gap-8">
        {shown.accounts.map((account) => (
          <AccountTable
            key={account.currency}
            account={account}
            period={shown}
            overdue={
              debts.isError ? undefined : debts.data?.totals.find((row) => row.currency === account.currency)?.overdue
            }
          />
        ))}
      </div>
    );
  }
}

/** On paper it also says who sends it, because the menu and the bar are not printed. */
function Heading({ statement: { customer, from, to } }: { statement: StatementResponse }) {
  const { company, branch } = useWorkspace();
  return (
    <>
      <div className="mb-6 hidden border-b pb-4 text-sm print:block">
        <p className="font-semibold text-base">{company?.legalName}</p>
        <p className="tabular-nums">RUC {company?.ruc}</p>
        <p>{branch ? `Sucursal: ${branch.name}` : "Todas las sucursales"}</p>
        <p className="mt-3 font-semibold text-base">Estado de cuenta</p>
      </div>
      <PageHeader
        title={customer.name}
        description={`${customer.docNumber} · Del ${formatDate(from)} al ${formatDate(to)}`}
      />
    </>
  );
}

function ExportStatement({ statement }: { statement: StatementResponse | undefined }) {
  const [failed, setFailed] = useState(false);
  return (
    <>
      {failed ? (
        <p role="alert" className="self-center text-destructive text-sm">
          No se pudo crear el archivo. Inténtalo de nuevo.
        </p>
      ) : null}
      <Button
        variant="outline"
        disabled={!statement?.accounts.length}
        onClick={() => {
          if (!statement) return;
          setFailed(false);
          const name = `estado de cuenta ${statement.customer.docNumber} ${statement.from} a ${statement.to}`;
          saveXlsx(name, statementSheets(statement)).catch((error) => {
            console.error(error);
            setFailed(true);
          });
        }}
      >
        <FileSpreadsheetIcon /> Exportar a Excel
      </Button>
    </>
  );
}

function AccountTable({
  account: { currency, opening, charged, collected, closing, entries },
  period,
  overdue,
}: {
  account: Account;
  period: { from: string; to: string };
  overdue: string | undefined;
}) {
  const name = CURRENCY_NAMES[currency];
  return (
    <section aria-label={name}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 className="font-semibold text-lg">{name}</h2>
        {overdue && Number(overdue) > 0 ? (
          <p className="text-destructive text-sm tabular-nums">Vencido a hoy: {formatMoney(overdue, currency)}</p>
        ) : null}
      </div>
      <div className="overflow-hidden rounded-xl border bg-card shadow-sm print:rounded-none print:shadow-none">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="px-3">Fecha</TableHead>
              <TableHead className="w-full px-3">Movimiento</TableHead>
              <TableHead className="px-3 text-right">Venta</TableHead>
              <TableHead className="px-3 text-right">Cobro</TableHead>
              <TableHead className="px-3 text-right">Saldo</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell className="px-3 tabular-nums">{formatDate(period.from)}</TableCell>
              <TableCell className="px-3 text-muted-foreground">Saldo anterior</TableCell>
              <TableCell colSpan={2} />
              <Amount value={opening} currency={currency} />
            </TableRow>
            {entries.map((entry) => (
              <TableRow key={entry.id} className="break-inside-avoid">
                <TableCell className="px-3 align-top tabular-nums">{formatDate(entry.date)}</TableCell>
                <TableCell className="wrap-anywhere min-w-48 whitespace-normal px-3">
                  <span className="block font-medium">{describeEntry(entry)}</span>
                  <span className="block text-muted-foreground tabular-nums">{explainEntry(entry)}</span>
                </TableCell>
                <Amount value={entry.kind === "sale" ? entry.amount : null} currency={currency} />
                <Amount value={entry.kind === "sale" ? null : withoutSign(entry.amount)} currency={currency} />
                <Amount value={entry.balance} currency={currency} />
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="px-3 tabular-nums">{formatDate(period.to)}</TableCell>
              <TableCell className="px-3">Saldo final</TableCell>
              <Amount value={charged} currency={currency} />
              <Amount value={collected} currency={currency} />
              <Amount value={closing} currency={currency} />
            </TableRow>
          </TableFooter>
        </Table>
      </div>
    </section>
  );
}

const Amount = ({ value, currency }: { value: string | null; currency: Currency }) => (
  <TableCell className="px-3 text-right align-top tabular-nums">{value && formatMoney(value, currency)}</TableCell>
);
