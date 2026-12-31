"use client";

import type { Product } from "@ticketya/erp-api/schemas/products";
import { PercentIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useMemo } from "react";
import { PageHeader } from "@/components/common";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { parseResponse } from "@/lib/api";
import { withIgv } from "@/lib/igv";
import type { Column, ListQuery } from "@/lib/list";
import {
  canEditProducts,
  canSeeCosts,
  costWarning,
  formatPrice,
  IGV_TYPES,
  PRICES_PATH,
  PRODUCTS_PATH,
} from "@/lib/products";
import { cn } from "@/lib/utils";
import { useBrands, useFamilies, useIgvRate } from "./queries";

const dash = <span className="text-muted-foreground">—</span>;
const decimalCell = (value: string | null | undefined) => (value ? { type: "decimal" as const, value } : null);
const costCell = (cost: string | null | undefined, { lastCostIgvRate }: Product) =>
  decimalCell(cost && withIgv(cost, lastCostIgvRate ?? "0"));

function columnsOf(withCosts: boolean, igvRate: string | undefined): Column<Product>[] {
  const costs: Column<Product>[] = [
    { header: "Último costo con IGV (S/)", excel: (row) => costCell(row.lastCostPen, row), width: 24 },
    { header: "Último costo con IGV (US$)", excel: (row) => costCell(row.lastCostUsd, row), width: 24 },
  ];
  return [
    {
      header: "Código",
      cell: ({ code, sku }) => (
        <span className="tabular-nums">
          <span className="block max-w-40 truncate font-medium">{sku ?? code}</span>
          {sku ? <span className="block text-muted-foreground">{code}</span> : null}
        </span>
      ),
    },
    { header: "Código interno", excel: (product) => product.code, width: 14 },
    { header: "Código comercial", excel: (product) => product.sku, width: 20 },
    { header: "Código anterior", excel: (product) => product.previousCode, width: 20 },
    { header: "Código de barras", excel: (product) => product.barcode, width: 20 },
    {
      header: "Descripción",
      cell: ({ id, name, active }) => (
        <span className="flex items-center gap-2">
          <Link
            href={`${PRODUCTS_PATH}/${id}`}
            className="truncate font-medium text-primary underline-offset-4 hover:underline"
          >
            {name}
          </Link>
          {active ? null : <Badge variant="outline">Inactivo</Badge>}
        </span>
      ),
      excel: (product) => product.name,
      width: 50,
      className: "w-full max-w-0 min-w-64",
    },
    {
      header: "Marca",
      cell: ({ brand }) => (brand ? <span className="block max-w-36 truncate">{brand.name}</span> : dash),
      excel: (product) => product.brand?.name,
      width: 20,
    },
    {
      header: "Familia",
      cell: ({ family, group }) =>
        family ? (
          <>
            <span className="block max-w-40 truncate">{family.name}</span>
            {group ? <span className="block max-w-40 truncate text-muted-foreground">{group.name}</span> : null}
          </>
        ) : (
          dash
        ),
      excel: (product) => product.family?.name,
      width: 20,
    },
    { header: "Grupo", excel: (product) => product.group?.name, width: 20 },
    { header: "Unidad", cell: ({ unit }) => unit.name, excel: (product) => product.unit.name, width: 14 },
    {
      header: "Precio con IGV",
      cell: (product) => {
        const warning = costWarning(product, igvRate);
        return (
          <span className="tabular-nums">
            <span className={product.listPrice ? "block font-medium" : "block text-muted-foreground"}>
              {formatPrice(product.listPrice)}
            </span>
            {warning ? (
              <span title={warning} className="font-medium text-warning text-xs">
                Bajo el costo
              </span>
            ) : null}
          </span>
        );
      },
    },
    { header: "Precio de lista con IGV (S/)", excel: (product) => decimalCell(product.listPrice), width: 26 },
    { header: "Precio mínimo con IGV (S/)", excel: (product) => decimalCell(product.minPrice), width: 26 },
    ...(withCosts ? costs : []),
    { header: "IGV", excel: (product) => IGV_TYPES[product.igvType], width: 12 },
    { header: "Proveedor", excel: (product) => product.supplier?.name, width: 30 },
    { header: "Código SUNAT", excel: (product) => product.sunatCode, width: 14 },
    { header: "Estado", excel: (product) => (product.active ? "Activo" : "Inactivo"), width: 12 },
  ];
}

const optionsOf = (rows: readonly { id: string; name: string }[] = []) =>
  Object.fromEntries(rows.map(({ id, name }) => [id, name]));

export function ProductList() {
  const { api, session } = useWorkspace();
  const families = useFamilies();
  const brands = useBrands();
  const igvRate = useIgvRate();
  const withCosts = canSeeCosts(session);
  const columns = useMemo(() => columnsOf(withCosts, igvRate), [withCosts, igvRate]);
  const fetchPage = useCallback(
    async (query: ListQuery) => {
      const { products, total } = await parseResponse(api.products.$get({ query }));
      return { rows: products, total };
    },
    [api],
  );
  const add = canEditProducts(session) ? (
    <>
      <Link href={PRICES_PATH} className={cn(buttonVariants({ variant: "outline", size: "lg" }))}>
        <PercentIcon /> Cambiar precios
      </Link>
      <Link href={`${PRODUCTS_PATH}/new`} className={cn(buttonVariants({ size: "lg" }))}>
        <PlusIcon /> Nuevo producto
      </Link>
    </>
  ) : null;
  return (
    <>
      <PageHeader title="Productos" description="Lo que compras y vendes, con sus códigos y precios." actions={add} />
      <DataList
        queryKey={["products"]}
        fetchPage={fetchPage}
        columns={columns}
        rowKey={(product) => product.id}
        search="Buscar por código o descripción"
        selects={{
          familyId: { label: "Familia", options: optionsOf(families.data) },
          brandId: { label: "Marca", options: optionsOf(brands.data) },
          includeInactive: { label: "Estado", all: "Activos", options: { true: "Activos e inactivos" } },
        }}
        exportName="productos"
        empty={{
          title: "No hay productos activos",
          description: "Aquí verás cada producto con sus códigos y su precio. Los inactivos están en el filtro Estado.",
        }}
      />
    </>
  );
}
