"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { Product } from "@ticketya/erp-api/schemas/products";
import type { ProductPurchase } from "@ticketya/erp-api/schemas/purchases";
import { decimal as exact } from "@ticketya/erp-db/decimal";
import { toLimaExcelSerial } from "@ticketya/shared";
import Link from "next/link";
import { useCallback, useMemo } from "react";
import { useBranchNotice } from "@/components/inventory/branch-notice";
import { DataList } from "@/components/list/data-list";
import { branchNames } from "@/components/purchases/payable-list";
import { canSeePurchases } from "@/components/purchases/purchase-list";
import { useWorkspace } from "@/components/shell/workspace";
import { type Currency, formatUnitPrice } from "@/lib/amounts";
import { parseResponse } from "@/lib/api";
import { branchColumn } from "@/lib/branches";
import { formatDate } from "@/lib/dates";
import type { Column, ListQuery } from "@/lib/list";
import { formatPurchase } from "@/lib/purchases";
import { formatQuantity } from "@/lib/stock";

type Row = ProductPurchase & { branchName: string };

const decimal = (value: string) => ({ type: "decimal", value }) as const;
/** 4 decimals: the IGV of a cost that was rounded without it would make S/ 10.00 look like S/ 9.9999997. */
const formatCost = (cost: string, currency: Currency) => formatUnitPrice(exact(cost).toFixed(4), currency);
const BRANCH: Column<Row> = { ...branchColumn<Row>(), className: "min-w-20 whitespace-normal lg:min-w-24" };

const COLUMNS: Column<Row>[] = [
  {
    header: "Fecha",
    cell: ({ purchase }) => (
      <span className="tabular-nums">
        <span className="block">{formatDate(purchase.issueDate)}</span>
        <Link href={`/purchases/${purchase.id}`} className="text-primary underline-offset-4 hover:underline">
          {formatPurchase(purchase)}
        </Link>
      </span>
    ),
    excel: ({ purchase }) => ({ type: "date", value: toLimaExcelSerial(`${purchase.issueDate}T00:00:00-05:00`) }),
    width: 14,
  },
  {
    header: "Proveedor",
    cell: ({ purchase: { supplier } }) => (
      <>
        <Link
          href={`/suppliers/${supplier.id}`}
          className="block truncate font-medium text-primary underline-offset-4 hover:underline"
        >
          {supplier.name}
        </Link>
        <span className="block text-muted-foreground tabular-nums">{supplier.docNumber}</span>
      </>
    ),
    excel: ({ purchase }) => purchase.supplier.name,
    width: 40,
    className: "w-full max-w-0 min-w-28 lg:min-w-48",
  },
  { header: "RUC", excel: ({ purchase }) => purchase.supplier.docNumber, width: 14 },
  {
    header: "Costo unitario con IGV",
    cell: ({ costPen, costUsd }) => (
      <span className="whitespace-nowrap tabular-nums">
        <span className="block font-medium">{costUsd ? formatCost(costUsd, "USD") : formatCost(costPen, "PEN")}</span>
        {costUsd ? <span className="block text-muted-foreground">{formatCost(costPen, "PEN")}</span> : null}
      </span>
    ),
    // On a tablet the quantity must fit too.
    className: "whitespace-normal text-right lg:whitespace-nowrap",
  },
  { header: "Costo unitario con IGV (S/)", excel: ({ costPen }) => decimal(costPen), width: 26 },
  {
    header: "Costo unitario con IGV (US$)",
    excel: ({ costUsd }) => (costUsd ? decimal(costUsd) : null),
    width: 26,
  },
  {
    header: "Cantidad",
    cell: ({ quantity, returned, unitName }) => (
      <span className="tabular-nums">
        {formatQuantity(quantity)} <span className="text-muted-foreground">{unitName}</span>
        {Number(returned) > 0 ? (
          <span className="block text-muted-foreground">Devuelto: {formatQuantity(returned)}</span>
        ) : null}
      </span>
    ),
    excel: ({ quantity }) => decimal(quantity),
    width: 12,
    className: "text-right",
  },
  { header: "Devuelto", excel: ({ returned }) => decimal(returned), width: 12 },
  { header: "Unidad", excel: ({ unitName }) => unitName, width: 12 },
  { header: "Documento", excel: ({ purchase }) => formatPurchase(purchase), width: 26 },
];

/** From whom it was bought, when and at what cost. Only for who sees the purchases. */
export function ProductPurchases({ product }: { product: Product }) {
  const { session } = useWorkspace();
  if (!canSeePurchases(session.roles)) return null;
  return (
    <section aria-labelledby="purchases" className="mt-4">
      <h2 id="purchases" className="mb-3 font-semibold text-lg">
        Historial de compras
      </h2>
      <History product={product} />
    </section>
  );
}

function History({ product: { id: productId, code } }: { product: Product }) {
  const { api, branch, branchFilter, allBranches } = useWorkspace();
  const client = useQueryClient();
  const notice = useBranchNotice("Todavía no hay compras", "Aquí verás a quién le compró este producto.");
  const fetchPage = useCallback(
    async (query: ListQuery) => {
      const { lines, total } = await parseResponse(
        api.purchases.lines.$get({ query: { ...query, ...branchFilter, productId } }),
      );
      const nameOf = allBranches
        ? await branchNames(
            client,
            api,
            lines.map(({ purchase }) => purchase),
          )
        : () => "";
      return { rows: lines.map((line): Row => ({ ...line, branchName: nameOf(line.purchase.branchId) })), total };
    },
    [api, client, branchFilter, allBranches, productId],
  );
  const columns = useMemo(() => (allBranches ? [BRANCH, ...COLUMNS] : COLUMNS), [allBranches]);
  if (notice) return notice;
  return (
    <DataList
      queryKey={["product-purchases", productId, branchFilter?.branchId ?? "all"]}
      fetchPage={fetchPage}
      columns={columns}
      rowKey={({ id }) => id}
      exportName={`compras ${code}`}
      empty={{
        title: branch ? `Todavía no hay compras en ${branch.name}` : "Todavía no hay compras",
        description: "Aquí verás a quién le compraste este producto, cuándo y a cuánto.",
      }}
    />
  );
}
