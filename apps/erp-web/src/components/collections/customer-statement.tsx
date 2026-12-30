"use client";

import { useQuery } from "@tanstack/react-query";
import type { StatementResponse } from "@ticketya/erp-api/schemas/receivables";
import { sum, toAmount } from "@ticketya/erp-db/decimal";
import { FileSpreadsheetIcon, PrinterIcon } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useEffect, useState } from "react";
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
  PAYMENTS_PATH,
  statementSheets,
  withoutSign,
} from "@/lib/collections";
import { formatDate } from "@/lib/dates";
import { saveXlsx } from "@/lib/files";
import { useCollectionsNotice, useDebtPlace } from "./collections-notice";
import { RegisterPayment } from "./register-payment";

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

type Output = "print" | "excel";

function Statement({ customerId }: { customerId: string }) {
  const { api } = useWorkspace();
  const { place, branchFilter } = useDebtPlace();
  const [period, setPeriod] = useState<{ from?: string; to?: string }>({});
  const id = customerId.toLowerCase();
  const query = useQuery({
    // "list": whatever changes a list, such as a new sale, changes this too.
    queryKey: ["list", "statement", id, place, period],
    // Together: without what is overdue, the paper would seem to say that nothing is.
    queryFn: async () => {
      const [statement, { today, totals }] = await Promise.all([
        parseResponse(api.receivables.statement.$get({ query: { customerId, ...branchFilter, ...period } })),
        parseResponse(api.receivables.aging.$get({ query: { customerId, ...branchFilter } })),
      ]);
      return { ...statement, today, totals };
    },
    // The name and the dates stay where they are while a new period loads.
    placeholderData: (previous, last) =>
      last?.queryKey[2] === id && last.queryKey[3] === place ? previous : undefined,
  });
  const setDay = (name: "from" | "to") => (day: string) =>
    setPeriod(({ [name]: _, ...others }) => (day ? { ...others, [name]: day } : others));

  const shown = query.isError || query.isPlaceholderData ? undefined : query.data;
  const nothing = query.isError || shown?.accounts.length === 0;
  // A click right after typing a date comes before its period: it waits, instead of getting lost.
  const [wanted, setWanted] = useState<Output | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!wanted || (!shown && !nothing)) return;
    setWanted(null);
    if (!shown || nothing) return;
    if (wanted === "print") return window.print();
    setFailed(false);
    const name = `estado de cuenta ${shown.customer.docNumber} ${shown.from} a ${shown.to}`;
    saveXlsx(name, statementSheets(shown)).catch((error) => {
      console.error(error);
      setFailed(true);
    });
  }, [wanted, shown, nothing]);

  const chosen = Object.keys(period).length > 0;
  const status = apiErrorStatus(query.error);
  // 400 without dates: the address was typed or cut, and it is not an id.
  if (status === 404 || (status === 400 && !chosen)) {
    return <EmptyState title="No encontramos este cliente" description="Puede que el enlace esté incompleto." />;
  }
  // By its totals of today: the debt may be older than this period.
  const register = query.data ? (
    <div className="contents print:hidden">
      <RegisterPayment customer={query.data.customer} owes={query.data.totals.length > 0} />
    </div>
  ) : null;
  return (
    <>
      {query.data ? <Heading statement={query.data} actions={register} /> : <PageHeader title="Estado de cuenta" />}
      <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 print:hidden">
        <DateFilter label="Desde" onChange={setDay("from")} />
        <DateFilter label="Hasta" onChange={setDay("to")} />
        <div className="ml-auto flex flex-wrap gap-2">
          {failed ? (
            <p role="alert" className="self-center text-destructive text-sm">
              No se pudo crear el archivo. Inténtalo de nuevo.
            </p>
          ) : null}
          <Button variant="outline" disabled={nothing} onClick={() => setWanted("excel")}>
            <FileSpreadsheetIcon /> Exportar a Excel
          </Button>
          <Button variant="outline" disabled={nothing} onClick={() => setWanted("print")}>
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
            overdue={shown.totals.find((row) => row.currency === account.currency)?.overdue}
          />
        ))}
      </div>
    );
  }
}

const Heading = ({
  statement: { customer, from, to },
  actions,
}: {
  statement: StatementResponse;
  actions: ReactNode;
}) => (
  <>
    <p className="hidden font-semibold print:block">Estado de cuenta</p>
    <PageHeader
      title={customer.name}
      description={`${customer.docNumber} · Del ${formatDate(from)} al ${formatDate(to)}`}
      actions={actions}
    />
  </>
);

function AccountTable({
  account: { currency, opening, charged, collected, credited, closing, entries },
  period,
  overdue,
}: {
  account: Account;
  period: { from: string; to: string; today: string };
  overdue: string | undefined;
}) {
  const name = CURRENCY_NAMES[currency];
  return (
    <section aria-label={name}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 className="font-semibold text-lg">{name}</h2>
        {overdue && Number(overdue) > 0 ? (
          <p className="text-destructive text-sm tabular-nums">
            Vencido al {formatDate(period.today)}: {formatMoney(overdue, currency)}
          </p>
        ) : null}
      </div>
      <div className="overflow-hidden rounded-xl border bg-card shadow-sm print:rounded-none print:shadow-none">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="px-3">Fecha</TableHead>
              <TableHead className="w-full px-3">Movimiento</TableHead>
              <TableHead className="px-3 text-right">Venta</TableHead>
              <TableHead className="px-3 text-right">Abono</TableHead>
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
              <TableRow key={`${entry.kind}-${entry.id}`} className="break-inside-avoid">
                <TableCell className="px-3 align-top tabular-nums">{formatDate(entry.date)}</TableCell>
                <TableCell className="wrap-anywhere min-w-48 whitespace-normal px-3">
                  {entry.kind === "collection" ? (
                    <Link
                      href={`${PAYMENTS_PATH}/${entry.id}`}
                      className="block font-medium text-primary underline-offset-4 hover:underline print:text-inherit"
                    >
                      {describeEntry(entry)}
                    </Link>
                  ) : (
                    <span className="block font-medium">{describeEntry(entry)}</span>
                  )}
                  <span className="block text-muted-foreground tabular-nums">{explainEntry(entry)}</span>
                </TableCell>
                <Amount value={entry.kind === "sale" ? entry.amount : null} currency={currency} />
                <Amount value={entry.kind === "sale" ? null : withoutSign(entry.amount)} currency={currency} />
                <Amount value={entry.balance} currency={currency} />
              </TableRow>
            ))}
          </TableBody>
          {/* As one more group of rows: browsers repeat a footer at the end of every printed page. */}
          <TableFooter className="print:table-row-group">
            <TableRow>
              <TableCell className="px-3 tabular-nums">{formatDate(period.to)}</TableCell>
              <TableCell className="px-3">Saldo final</TableCell>
              <Amount value={charged} currency={currency} />
              <Amount value={toAmount(sum([collected, credited]))} currency={currency} />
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
