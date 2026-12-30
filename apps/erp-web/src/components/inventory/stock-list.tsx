"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProductStock } from "@ticketya/erp-api/schemas/stock";
import { useCallback, useMemo } from "react";
import { EmptyState, ErrorState } from "@/components/common";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { parseResponse } from "@/lib/api";
import { NO_BRANCH } from "@/lib/branches";
import type { Column, ListFilters, ListQuery } from "@/lib/list";
import { formatQuantity, isNegative, namePlaces, type Place, placeColumns, quantitiesByPlace } from "@/lib/stock";
import { cn } from "@/lib/utils";
import { placesQuery } from "./places";

const LEVELS = { positive: "Con stock", zero: "Sin stock", negative: "En negativo" } as const;

function Quantity({ value, className }: { value: string; className?: string }) {
  return (
    <span className={cn("tabular-nums", isNegative(value) && "font-medium text-destructive", className)}>
      {formatQuantity(value)}
    </span>
  );
}

const statusOf = ({ product }: ProductStock) =>
  product.deletedAt ? "Eliminado" : product.active ? "Activo" : "Inactivo";

const columnsOf = (places: readonly Place[]): Column<ProductStock>[] => [
  {
    header: "Producto",
    cell: (row) => (
      <>
        <span className="flex items-center gap-2">
          <span className="line-clamp-3 whitespace-normal font-medium">{row.product.name}</span>
          {statusOf(row) === "Activo" ? null : <Badge variant="outline">{statusOf(row)}</Badge>}
        </span>
        <span className="block truncate text-muted-foreground tabular-nums">
          {[row.product.code, row.product.sku].filter(Boolean).join(" · ")}
        </span>
      </>
    ),
    excel: ({ product }) => product.name,
    width: 40,
    className: "w-full max-w-0 min-w-56",
  },
  { header: "Código", excel: ({ product }) => product.code, width: 12 },
  { header: "SKU", excel: ({ product }) => product.sku, width: 16 },
  { header: "Estado", excel: statusOf, width: 12 },
  {
    header: "Por almacén",
    cell: (row) => (
      <ul className="grid gap-0.5">
        {quantitiesByPlace(row, places).map(({ id, name, quantity }) => (
          <li key={id} className="flex justify-between gap-4">
            <span className="text-muted-foreground">{name}</span>
            <Quantity value={quantity} />
          </li>
        ))}
      </ul>
    ),
  },
  ...placeColumns(places),
  {
    header: "Total",
    cell: ({ quantity }) => <Quantity value={quantity} className="font-medium" />,
    excel: ({ quantity }) => ({ type: "decimal", value: quantity }),
    width: 14,
    className: "text-right",
  },
  {
    header: "Unidad",
    cell: ({ product }) => product.unit.name,
    excel: ({ product }) => product.unit.name,
    width: 14,
  },
];

const byId = (rows: readonly { id: string; name: string }[]) =>
  Object.fromEntries(rows.map(({ id, name }) => [id, name]));

/** What there is of each product in the branch, or in all of them. */
export function StockList() {
  const { api, company, branches, branch, branchFilter } = useWorkspace();
  const branchId = branchFilter?.branchId;
  const queryClient = useQueryClient();
  const places = useQuery(placesQuery(api));
  const catalogs = useQuery({
    queryKey: ["stock-filters"],
    queryFn: async () => {
      const [{ families }, { brands }] = await Promise.all([
        parseResponse(api["product-families"].$get()),
        parseResponse(api.brands.$get()),
      ]);
      return { families, brands };
    },
  });
  const named = useMemo(
    () => (places.data ? namePlaces(places.data.branches, places.data.warehouses, branchId) : []),
    [places.data, branchId],
  );
  const columns = useMemo(() => columnsOf(named), [named]);
  // The filter stays in the address when the branch changes, and it was a warehouse of the other one.
  const chosenPlace = useCallback((warehouseId?: string) => named.find(({ id }) => id === warehouseId)?.id, [named]);
  const fetchPage = useCallback(
    async ({ warehouseId, level, ...query }: ListQuery) => {
      const place = { ...branchFilter, warehouseId: chosenPlace(warehouseId) };
      const { stock, total } = await parseResponse(
        api.stock.$get({ query: { ...query, ...place, level: level as keyof typeof LEVELS | undefined } }),
      );
      // A warehouse opened with this screen on: without its name, the total would not add up.
      const known = queryClient.getQueryData(placesQuery(api).queryKey)?.warehouses ?? [];
      const isNew = (id: string) => !known.some((warehouse) => warehouse.id === id);
      if (stock.some((row) => row.warehouses.some((at) => Number(at.quantity) !== 0 && isNew(at.warehouseId)))) {
        await queryClient.fetchQuery({ ...placesQuery(api), staleTime: 0 });
      }
      return { rows: stock, total };
    },
    [api, branchFilter, chosenPlace, queryClient],
  );
  const excelColumns = useCallback(
    ({ warehouseId }: ListFilters) => {
      // Not `named`: the rows may have brought a new warehouse.
      const latest = queryClient.getQueryData(placesQuery(api).queryKey);
      const all = latest ? namePlaces(latest.branches, latest.warehouses, branchId) : named;
      const chosen = chosenPlace(warehouseId);
      // The API leaves out the others, which would look empty.
      return columnsOf(chosen ? all.filter(({ id }) => id === chosen) : all);
    },
    [api, branchId, chosenPlace, named, queryClient],
  );
  if (!company) {
    return (
      <EmptyState
        title="Todavía no hay stock"
        description="Primero registra los datos de tu empresa en Configuración."
      />
    );
  }
  if (!branchFilter) {
    return branches.length === 0 ? (
      <EmptyState title="No hay sucursales para ver" description={NO_BRANCH} />
    ) : (
      <EmptyState title="Elige una sucursal" description="Aquí verás lo que hay en sus almacenes." />
    );
  }
  const failed = [places, catalogs].filter((query) => query.isError && query.data === undefined);
  if (failed[0]) {
    return <ErrorState error={failed[0].error} onRetry={() => failed.map((query) => query.refetch())} />;
  }
  if (!places.data || !catalogs.data) return <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;
  return (
    <DataList
      queryKey={["stock", branchId ?? "all"]}
      fetchPage={fetchPage}
      columns={columns}
      rowKey={({ product }) => product.id}
      search="Buscar por nombre, código o marca"
      selects={{
        level: { label: "Stock", options: LEVELS },
        // Also with a single one: «Quitar filtros» only removes the filters on offer.
        warehouseId: { label: "Almacén", options: byId(named) },
        familyId: { label: "Familia", options: byId(catalogs.data.families) },
        brandId: { label: "Marca", options: byId(catalogs.data.brands) },
      }}
      excelColumns={excelColumns}
      exportName={`stock ${branch?.name ?? "todas las sucursales"}`}
      empty={{ title: "Todavía no hay productos", description: "Regístralos para ver cuánto hay de cada uno." }}
    />
  );
}
