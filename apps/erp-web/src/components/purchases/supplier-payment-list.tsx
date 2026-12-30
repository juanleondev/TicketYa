"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SupplierPaymentSummary } from "@ticketya/erp-api/schemas/supplier-payments";
import Link from "next/link";
import { useCallback, useMemo } from "react";
import { useDebtPlace } from "@/components/collections/collections-notice";
import { useBranchNotice } from "@/components/inventory/branch-notice";
import { placesQuery } from "@/components/inventory/places";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Badge } from "@/components/ui/badge";
import { formatMoney } from "@/lib/amounts";
import { parseResponse } from "@/lib/api";
import { branchColumn } from "@/lib/branches";
import { CURRENCY_NAMES } from "@/lib/collections";
import { excelDate, formatDate } from "@/lib/dates";
import type { Column, ListQuery } from "@/lib/list";
import { METHODS } from "@/lib/payment";
import { SUPPLIER_PAYMENTS_PATH, type SupplierPaymentMethod } from "@/lib/supplier-payments";
import { cn } from "@/lib/utils";
import { branchNames } from "./payable-list";
import { canSeePurchases, NoPurchases, SupplierFilter } from "./purchase-list";

type Row = SupplierPaymentSummary & { branchName: string };

const COLUMNS: Column<Row>[] = [
  {
    header: "Fecha",
    cell: ({ id, paidDate }) => (
      <Link
        href={`${SUPPLIER_PAYMENTS_PATH}/${id}`}
        className="font-medium text-primary tabular-nums underline-offset-4 hover:underline"
      >
        {formatDate(paidDate)}
      </Link>
    ),
    excel: ({ paidDate }) => excelDate(paidDate),
    width: 12,
  },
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
  {
    header: "Medio de pago",
    cell: ({ method, reference }) => (
      <>
        {METHODS[method]}
        {reference ? (
          <span className="wrap-anywhere block max-w-56 whitespace-normal text-muted-foreground">{reference}</span>
        ) : null}
      </>
    ),
    excel: ({ method }) => METHODS[method],
    width: 18,
    // With the branches, on a tablet the amount would be out of sight.
    className: "min-w-24 whitespace-normal",
  },
  { header: "N.º de operación", excel: ({ reference }) => reference, width: 24 },
  {
    header: "Estado",
    cell: ({ voidedAt }) => (voidedAt ? <Badge variant="destructive">Anulado</Badge> : null),
    excel: ({ voidedAt }) => (voidedAt ? "Anulado" : "Vigente"),
    width: 10,
  },
  { header: "Motivo de anulación", excel: ({ voidReason }) => voidReason, width: 30 },
  { header: "Moneda", excel: ({ currency }) => CURRENCY_NAMES[currency], width: 10 },
  {
    header: "Monto",
    cell: ({ total, currency, voidedAt }) => (
      <span className={cn("tabular-nums", voidedAt && "text-muted-foreground line-through")}>
        {formatMoney(total, currency)}
      </span>
    ),
    excel: ({ total }) => ({ type: "decimal", value: total }),
    width: 14,
    className: "text-right",
  },
];
const BRANCH: Column<Row> = { ...branchColumn<Row>(), className: "min-w-24 whitespace-normal" };

/** The money paid to the suppliers, the last first. */
export function SupplierPaymentList() {
  const { api, session, branch: current } = useWorkspace();
  const client = useQueryClient();
  const { place, branchFilter } = useDebtPlace();
  const branch = place === "all" ? null : current;
  const notice = useBranchNotice("Todavía no hay pagos", "Aquí verás lo que pagó a sus proveedores.");
  const fetchPage = useCallback(
    async ({ method, status, ...query }: ListQuery) => {
      const { payments, total } = await parseResponse(
        api["supplier-payments"].$get({
          query: {
            ...{ ...query, ...branchFilter },
            method: method as SupplierPaymentMethod | undefined,
            status: status as "active" | "voided" | undefined,
          },
        }),
      );
      const nameOf = place === "all" ? await branchNames(client, api, payments) : () => "";
      return { rows: payments.map((row): Row => ({ ...row, branchName: nameOf(row.branchId) })), total };
    },
    [api, client, branchFilter, place],
  );
  // A business may have a single branch, and then its name says nothing.
  const places = useQuery({ ...placesQuery(api), enabled: !branch });
  const several = !branch && (places.data?.branches.length ?? 0) > 1;
  const columns = useMemo(() => (several ? [BRANCH, ...COLUMNS] : COLUMNS), [several]);
  if (!canSeePurchases(session.roles)) return <NoPurchases />;
  if (notice) return notice;
  return (
    <DataList
      queryKey={["supplier-payments", place]}
      fetchPage={fetchPage}
      columns={columns}
      rowKey={({ id }) => id}
      dates
      fields={{ supplierId: (id, onChange) => <SupplierFilter id={id} onChange={onChange} /> }}
      selects={{
        method: { label: "Medio", options: METHODS, all: "Todos" },
        status: { label: "Estado", options: { active: "Vigentes", voided: "Anulados" }, all: "Todos" },
      }}
      exportName={`pagos ${branch?.name ?? (several ? "todas las sucursales" : "")}`.trim().toLowerCase()}
      empty={{
        title: branch ? `Todavía no hay pagos en ${branch.name}` : "Todavía no hay pagos",
        description: "Registra uno desde Por pagar o desde la compra.",
      }}
    />
  );
}
