"use client";

import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PayableListQuery } from "@ticketya/erp-api/schemas/payables";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useMemo } from "react";
import { useDebtPlace } from "@/components/collections/collections-notice";
import { useBranchNotice } from "@/components/inventory/branch-notice";
import { placesQuery } from "@/components/inventory/places";
import { DataList } from "@/components/list/data-list";
import { DateFilter } from "@/components/list/list-filters";
import { useWorkspace } from "@/components/shell/workspace";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/amounts";
import { type Api, parseResponse } from "@/lib/api";
import { branchColumn } from "@/lib/branches";
import { CURRENCY_NAMES } from "@/lib/collections";
import { excelDate, formatDate } from "@/lib/dates";
import type { Column, ListQuery } from "@/lib/list";
import { daysLate, explainDueDate, type Payable, STATUSES } from "@/lib/payables";
import { DOCUMENT_TYPES, formatPurchase } from "@/lib/purchases";
import { cn } from "@/lib/utils";
import { canBuy, canSeePurchases, NoPurchases, SupplierFilter } from "./purchase-list";
import { RegisterSupplierPayment } from "./register-supplier-payment";

type Row = Payable & { today: string; branchName: string };

const COLUMNS: Column<Row>[] = [
  {
    header: "Vence",
    cell: (row) => (
      <span className="tabular-nums">
        <span className="block">{formatDate(row.dueDate)}</span>
        <span className={cn("block text-xs", daysLate(row, row.today) > 0 ? "text-destructive" : "text-warning")}>
          {explainDueDate(row, row.today)}
        </span>
      </span>
    ),
    excel: ({ dueDate }) => excelDate(dueDate),
    width: 18,
  },
  {
    header: "Días de atraso",
    excel: (row) => daysLate(row, row.today) || null,
    width: 14,
  },
  {
    header: "Compra",
    cell: ({ purchase }) => (
      <>
        <Link
          href={`/purchases/${purchase.id}`}
          className="font-medium text-primary tabular-nums underline-offset-4 hover:underline"
        >
          {formatPurchase(purchase)}
        </Link>
        {purchase.issueDate ? (
          <span className="block text-muted-foreground text-xs tabular-nums">del {formatDate(purchase.issueDate)}</span>
        ) : null}
      </>
    ),
  },
  { header: "Tipo", excel: ({ purchase }) => DOCUMENT_TYPES[purchase.documentType], width: 16 },
  { header: "Serie", excel: ({ purchase }) => purchase.series, width: 10 },
  { header: "Número", excel: ({ purchase }) => purchase.number, width: 14 },
  { header: "Emisión", excel: ({ purchase }) => purchase.issueDate && excelDate(purchase.issueDate), width: 18 },
  {
    header: "Proveedor",
    cell: ({ supplier }) => (
      <>
        <span className="line-clamp-2 whitespace-normal">{supplier.name}</span>
        <span className="block text-muted-foreground tabular-nums">{supplier.docNumber}</span>
      </>
    ),
    excel: ({ supplier }) => supplier.name,
    width: 40,
    className: "w-full max-w-0 min-w-32 lg:min-w-48",
  },
  { header: "RUC", excel: ({ supplier }) => supplier.docNumber, width: 14 },
  { header: "Moneda", excel: ({ currency }) => CURRENCY_NAMES[currency], width: 10 },
  {
    header: "Total de la compra",
    cell: ({ amount, currency }) => <span className="tabular-nums">{formatMoney(amount, currency)}</span>,
    excel: ({ amount }) => ({ type: "decimal", value: amount }),
    width: 18,
    // On a tablet what is owed must fit. The page of the purchase has it.
    className: "hidden text-right lg:table-cell",
  },
  {
    header: "Debes",
    cell: ({ balance, currency }) =>
      Number(balance) === 0 ? (
        <span className="text-muted-foreground">—</span>
      ) : (
        <span className="font-medium tabular-nums">{formatMoney(balance, currency)}</span>
      ),
    excel: ({ balance }) => ({ type: "decimal", value: balance }),
    width: 16,
    className: "text-right",
  },
];

/** It wraps: on a tablet a long name would push what is owed out of sight. */
const BRANCH: Column<Row> = { ...branchColumn<Row>(), className: "min-w-24 whitespace-normal" };

/** The names of the branches of some rows, the closed ones too: what is theirs still counts. */
export async function branchNames(client: QueryClient, api: Api, rows: readonly { branchId: string }[]) {
  let { branches } = await client.fetchQuery(placesQuery(api));
  if (!rows.every(({ branchId }) => branches.some(({ id }) => id === branchId))) {
    // A branch opened with the screen on.
    ({ branches } = await client.fetchQuery({ ...placesQuery(api), staleTime: 0 }));
  }
  return (id: string) => branches.find((branch) => branch.id === id)?.name ?? "—";
}

/** What is owed to the suppliers, purchase by purchase, in the branch or in all of them. */
export function PayableList() {
  const { api, session, branch: current } = useWorkspace();
  const client = useQueryClient();
  const { place, branchFilter } = useDebtPlace();
  const everywhere = place === "all";
  const branch = everywhere ? null : current;
  const notice = useBranchNotice("Todavía no hay deudas", "Aquí verás lo que debe a sus proveedores.");
  const fetchPage = useCallback(
    async (query: ListQuery) => {
      // The filters of the screen are the ones of the API.
      const filters = query as Pick<PayableListQuery, "status" | "currency"> & ListQuery;
      const { payables, total, today } = await parseResponse(
        api.payables.$get({ query: { ...filters, ...branchFilter } }),
      );
      const nameOf = everywhere ? await branchNames(client, api, payables) : () => "";
      return { rows: payables.map((row): Row => ({ ...row, today, branchName: nameOf(row.branchId) })), total };
    },
    [api, client, branchFilter, everywhere],
  );
  // A business may have a single branch, and then its name says nothing.
  const places = useQuery({ ...placesQuery(api), enabled: everywhere });
  const several = everywhere && (places.data?.branches.length ?? 0) > 1;
  const columns = useMemo(() => (several ? [BRANCH, ...COLUMNS] : COLUMNS), [several]);

  if (!canSeePurchases(session.roles)) return <NoPurchases />;
  if (notice) return notice;
  return (
    <div className="grid gap-6">
      <Totals />
      <DataList
        queryKey={["payables", place]}
        fetchPage={fetchPage}
        columns={columns}
        rowKey={({ id }) => id}
        selects={{
          status: { label: "Estado", options: STATUSES, all: "Por pagar" },
          currency: { label: "Moneda", options: CURRENCY_NAMES, all: "Todas" },
        }}
        fields={{
          supplierId: (id, onChange) => <SupplierFilter id={id} onChange={onChange} />,
          dueTo: (day, onChange) => <DateFilter label="Vence hasta" initial={day} onChange={onChange} />,
        }}
        exportName={`por pagar ${branch?.name ?? (several ? "todas las sucursales" : "")}`.trim().toLowerCase()}
        empty={{
          title: branch ? `No debes nada en ${branch.name}` : "No debes nada",
          description: "Aquí verás lo que falta pagar de cada compra.",
        }}
      />
    </div>
  );
}

/** All that is owed, or only to the supplier of the list: the other filters do not change it. */
function Totals() {
  const { api } = useWorkspace();
  const { place, branchFilter } = useDebtPlace();
  const supplierId = useSearchParams().get("supplierId") ?? "";
  const { data, isError, refetch } = useQuery({
    queryKey: ["list", "payable-totals", place, supplierId],
    queryFn: () =>
      parseResponse(
        api.payables.$get({ query: { ...branchFilter, ...(supplierId && { supplierId }), pageSize: "1" } }),
      ),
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
  // Of the same height, so that the filters below do not move.
  if (!data) return <Skeleton className="h-[5.375rem] rounded-xl" />;
  if (data.totals.length === 0) return null;
  return (
    <section aria-label={supplierId ? "Totales del proveedor" : "Totales"} className="grid gap-3 sm:grid-cols-2">
      {data.totals.map(({ currency, balance, overdue }) => (
        <dl key={currency} className="flex flex-wrap gap-x-10 gap-y-2 rounded-xl border bg-card p-4 shadow-sm">
          <div>
            <dt className="text-muted-foreground text-sm">
              {supplierId ? "Le debes" : "Debes"} en {CURRENCY_NAMES[currency].toLowerCase()}
            </dt>
            <dd className="font-semibold text-2xl text-primary tabular-nums">{formatMoney(balance, currency)}</dd>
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

/** For the supplier of the list, or asking which one. */
export function PaySupplier() {
  const { session, company, readOnly, allBranches } = useWorkspace();
  const { branchFilter } = useDebtPlace();
  const supplierId = useSearchParams().get("supplierId") ?? undefined;
  if (!company || !canBuy(session.roles)) return null;
  // The form asks which branch, and only here is the debt of a closed one seen.
  return (
    <RegisterSupplierPayment
      // What it said was of the supplier and the branch of before.
      key={`${supplierId} ${branchFilter?.branchId}`}
      supplierId={supplierId}
      filters={{ ...branchFilter }}
      disabledReason={allBranches ? null : readOnly}
    />
  );
}
