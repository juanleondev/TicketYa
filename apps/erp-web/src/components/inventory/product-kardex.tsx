"use client";

import { type QueryClient, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProductStock } from "@ticketya/erp-api/schemas/stock";
import { formatLimaDateTime, toLimaExcelSerial } from "@ticketya/shared";
import Link from "next/link";
import { useCallback, useMemo } from "react";
import { z } from "zod";
import { EmptyState, ErrorState, PageHeader } from "@/components/common";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { type Api, apiErrorStatus, parseResponse } from "@/lib/api";
import { formatWithIgv, withIgv } from "@/lib/igv";
import type { Column, ListQuery } from "@/lib/list";
import {
  describeReason,
  describeSource,
  formatChange,
  isNegative,
  type Movement,
  namePlaces,
  type Place,
  quantitiesByPlace,
  statusOf,
  wasLate,
} from "@/lib/stock";
import { ADJUSTMENTS_PATH } from "@/lib/stock-adjustments";
import { COUNTS_PATH } from "@/lib/stock-counts";
import { cn } from "@/lib/utils";
import { BackLink } from "./back-link";
import { useBranchNotice } from "./branch-notice";
import { type Places, placesQuery, refreshPlaces } from "./places";
import { Quantity } from "./quantity";

const LOADING = <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;

const productQuery = (api: Api, queryClient: QueryClient, id: string) =>
  queryOptions({
    queryKey: ["product-stock", id.toLowerCase()],
    queryFn: async () => {
      const stock = await parseResponse(api.stock[":id"].$get({ param: { id } }));
      await refreshPlaces(queryClient, api, warehousesWithStock(stock));
      return stock;
    },
  });

/** A product: what there is in each warehouse, and every movement that explains it. */
export function ProductKardex({ id }: { id: string }) {
  const { api } = useWorkspace();
  // The API has other addresses under the same path.
  const isId = z.uuid().safeParse(id).success;
  const places = useQuery(placesQuery(api));
  const queryClient = useQueryClient();
  const product = useQuery({ ...productQuery(api, queryClient, id), enabled: isId });
  return (
    <>
      <BackLink href="/inventory/stock">Stock</BackLink>
      {content()}
    </>
  );

  function content() {
    if (!isId || apiErrorStatus(product.error) === 404) {
      return <EmptyState title="No encontramos este producto" description="Puede que el enlace esté incompleto." />;
    }
    // Quantities that could not be refreshed may be out of date: say so instead of showing them.
    const failed = [product, places].filter(
      (query) => query.isError && (query === product || query.data === undefined),
    );
    if (failed[0]) {
      return <ErrorState error={failed[0].error} onRetry={() => failed.map((query) => query.refetch())} />;
    }
    if (!product.data || !places.data) return LOADING;
    const { branches, warehouses } = places.data;
    return (
      <>
        <PageHeader
          title={product.data.product.name}
          description={[product.data.product.code, product.data.product.sku].filter(Boolean).join(" · ")}
          actions={
            statusOf(product.data.product) === "Activo" ? null : (
              <Badge variant="outline">{statusOf(product.data.product)}</Badge>
            )
          }
        />
        <CurrentStock stock={product.data} places={namePlaces(branches, warehouses)} />
        <h2 className="mt-8 mb-3 font-semibold text-lg">Movimientos</h2>
        <Movements stock={product.data} places={places.data} />
      </>
    );
  }
}

const warehousesWithStock = ({ warehouses }: ProductStock) =>
  warehouses.filter(({ quantity }) => Number(quantity) !== 0).map(({ warehouseId }) => warehouseId);

/** In every branch, also those whose movements the user does not read: they may ask for a transfer. */
function CurrentStock({ stock, places }: { stock: ProductStock; places: readonly Place[] }) {
  return (
    <section aria-label="Lo que hay ahora" className="rounded-xl border bg-card p-4 shadow-xs">
      <p className="text-muted-foreground text-sm">Hay en total</p>
      <p className="font-semibold text-2xl">
        <Quantity value={stock.quantity} />{" "}
        <span className="font-normal text-base text-muted-foreground">{stock.product.unit.name}</span>
      </p>
      <ul className="mt-3 flex flex-wrap gap-x-8 gap-y-2 text-sm">
        {quantitiesByPlace(stock, places).map(({ id, name, quantity }) => (
          <li key={id}>
            <span className="block text-muted-foreground">{name}</span>
            <Quantity value={quantity} className="font-medium" />
          </li>
        ))}
      </ul>
    </section>
  );
}

const SCREENS: Partial<Record<string, string>> = {
  transfer: "/inventory/transfers",
  adjustment: ADJUSTMENTS_PATH,
  stock_count: COUNTS_PATH,
  sales_document: "/sales",
  despatch_guide: "/despatch-guides",
};

/** Links the document once it has a screen. */
function SourceDocument({ source }: Pick<Movement, "source">) {
  const className = "block text-muted-foreground tabular-nums";
  const name = describeSource(source);
  const screen = SCREENS[source.type];
  if (!screen) return <span className={className}>{name}</span>;
  return (
    <Link href={`${screen}/${source.id}`} className={cn(className, "text-primary underline-offset-4 hover:underline")}>
      {name}
    </Link>
  );
}

const columnsOf = (places: readonly Place[], seesCost: boolean): Column<Movement>[] => {
  const placeOf = ({ warehouseId }: Movement) => places.find(({ id }) => id === warehouseId)?.name ?? "—";
  const decimal = (value: string) => ({ type: "decimal", value }) as const;
  const cost: Column<Movement> = {
    header: "Costo unitario con IGV (S/)",
    cell: ({ unitCost, unitCostIgvRate }) => (
      <span className="tabular-nums">{unitCost ? formatWithIgv(unitCost, unitCostIgvRate ?? "0", "PEN") : "—"}</span>
    ),
    excel: ({ unitCost, unitCostIgvRate }) => (unitCost ? decimal(withIgv(unitCost, unitCostIgvRate ?? "0")) : null),
    width: 26,
    // On a tablet the header takes several lines.
    className: "min-w-24 whitespace-normal text-right lg:whitespace-nowrap",
  };
  return [
    {
      header: "Fecha y hora",
      cell: (row) => (
        <span className="tabular-nums">
          {formatLimaDateTime(row.createdAt)}
          {wasLate(row) ? (
            <span className="block text-muted-foreground">Ocurrió: {formatLimaDateTime(row.occurredAt)}</span>
          ) : null}
        </span>
      ),
      excel: ({ createdAt }) => ({ type: "date", value: toLimaExcelSerial(createdAt) }),
      width: 18,
    },
    {
      header: "Ocurrió",
      excel: ({ occurredAt }) => ({ type: "date", value: toLimaExcelSerial(occurredAt) }),
      width: 18,
    },
    {
      header: "Movimiento",
      cell: (row) => (
        <>
          <span className="block font-medium">{describeReason(row)}</span>
          {row.source.document ? <SourceDocument source={row.source} /> : null}
        </>
      ),
      excel: describeReason,
      width: 26,
      className: "w-full",
    },
    { header: "Documento", excel: ({ source }) => describeSource(source), width: 24 },
    { header: "Almacén", cell: placeOf, excel: placeOf, width: 28 },
    {
      header: "Cantidad",
      cell: ({ quantity }) => <span className="tabular-nums">{formatChange(quantity)}</span>,
      className: "text-right",
    },
    { header: "Entrada", excel: ({ quantity }) => (isNegative(quantity) ? null : decimal(quantity)), width: 12 },
    {
      header: "Salida",
      excel: ({ quantity }) => (isNegative(quantity) ? decimal(quantity.slice(1)) : null),
      width: 12,
    },
    {
      header: "Quedó",
      cell: ({ balance }) => <Quantity value={balance} className="font-medium" />,
      excel: ({ balance }) => decimal(balance),
      width: 12,
      className: "text-right",
    },
    { header: "Unidad", excel: ({ unit }) => unit.name, width: 12 },
    ...(seesCost ? [cost] : []),
  ];
};

function Movements({ stock, places }: { stock: ProductStock; places: Places }) {
  const { api, session, branch, branchFilter } = useWorkspace();
  const notice = useBranchNotice();
  const queryClient = useQueryClient();
  const productId = stock.product.id;
  const branchId = branchFilter?.branchId;
  const named = useMemo(() => namePlaces(places.branches, places.warehouses, branchId), [places, branchId]);
  const seesCost = session.roles.some((role) => role === "owner" || role === "accountant");
  const columns = useMemo(() => columnsOf(named, seesCost), [named, seesCost]);
  const fetchPage = useCallback(
    async ({ warehouseId, ...query }: ListQuery) => {
      // The filter stays in the address when the branch changes, and it was a warehouse of the other one.
      const place = { ...branchFilter, warehouseId: named.find(({ id }) => id === warehouseId)?.id };
      const { movements, total } = await parseResponse(
        api.stock.movements.$get({ query: { ...query, ...place, productId } }),
      );
      await refreshPlaces(
        queryClient,
        api,
        movements.map((row) => row.warehouseId),
      );
      // What there is now goes with these movements, not with those of when the screen was opened.
      if (query.page === "1")
        void queryClient.prefetchQuery({ ...productQuery(api, queryClient, productId), staleTime: 0 });
      return { rows: movements, total };
    },
    [api, branchFilter, named, productId, queryClient],
  );
  const excelColumns = useCallback(() => {
    // Not `named`: the rows may have brought a new warehouse.
    const latest = queryClient.getQueryData(placesQuery(api).queryKey) ?? places;
    return columnsOf(namePlaces(latest.branches, latest.warehouses, branchId), seesCost);
  }, [api, branchId, places, queryClient, seesCost]);
  if (notice) return notice;
  return (
    <DataList
      queryKey={["stock-movements", productId, branchId ?? "all"]}
      fetchPage={fetchPage}
      columns={columns}
      rowKey={({ id }) => id}
      selects={{
        warehouseId: { label: "Almacén", options: Object.fromEntries(named.map(({ id, name }) => [id, name])) },
      }}
      dates
      excelColumns={excelColumns}
      exportName={`kardex ${stock.product.code}`}
      empty={{
        title: branch ? `Todavía no hay movimientos en ${branch.name}` : "Todavía no hay movimientos",
        description: "Aquí verás cada entrada y salida de este producto.",
      }}
    />
  );
}
