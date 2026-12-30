"use client";

import type { ProductStock } from "@ticketya/erp-api/schemas/stock";
import type { Ref } from "react";
import { SearchInput } from "@/components/form/search-input";
import { useWorkspace } from "@/components/shell/workspace";
import { parseResponse } from "@/lib/api";
import { formatQuantity } from "@/lib/stock";

/** What there is of a product in a warehouse. */
export const stockIn = ({ warehouses }: Pick<ProductStock, "warehouses">, warehouseId: string) =>
  warehouses.find((row) => row.warehouseId === warehouseId)?.quantity ?? "0.0000";

/** Looks for a product that is kept in stock, or that has something left there. */
export function StockProductSearch({
  warehouseId,
  inputRef,
  invalid,
  describedBy,
  onChoose,
}: {
  /** Undefined while there is none: it finds the product all the same. */
  warehouseId: string | undefined;
  inputRef?: Ref<HTMLInputElement>;
  invalid?: boolean;
  describedBy?: string;
  onChoose: (found: ProductStock, scanned: boolean) => void;
}) {
  const { api } = useWorkspace();
  return (
    <SearchInput<ProductStock>
      inputRef={inputRef}
      label="Agregar producto"
      placeholder="Busca por descripción, marca o código"
      queryKey={["stock-product", warehouseId ?? ""]}
      search={async (q) => (await parseResponse(api.stock.$get({ query: { q, warehouseId, pageSize: "10" } }))).stock}
      itemKey={({ product }) => product.id}
      itemLabel={({ product }) => product.name}
      renderItem={(found) => (
        <>
          <span className="grid min-w-0 flex-1">
            <span className="truncate font-medium">{found.product.name}</span>
            <span className="truncate text-muted-foreground text-xs">{found.product.sku ?? found.product.code}</span>
          </span>
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
            {warehouseId ? `Hay ${formatQuantity(stockIn(found, warehouseId))}` : null}
          </span>
        </>
      )}
      none="Ningún producto coincide."
      invalid={invalid}
      describedBy={describedBy}
      isExact={({ product }, text) =>
        [product.code, product.sku, product.barcode, product.previousCode].some(
          (own) => own?.toLowerCase() === text.toLowerCase(),
        )
      }
      onChoose={onChoose}
    />
  );
}
