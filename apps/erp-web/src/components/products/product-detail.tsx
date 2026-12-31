"use client";

import type { Product } from "@ticketya/erp-api/schemas/products";
import { formatLimaDateTime } from "@ticketya/shared";
import Link from "next/link";
import { BackLink, Item, ItemSection, Notice, PageHeader } from "@/components/common";
import { useWorkspace } from "@/components/shell/workspace";
import { buttonVariants } from "@/components/ui/button";
import { formatWithIgv } from "@/lib/igv";
import { canEditProducts, costWarning, formatPrice, IGV_TYPES, PRODUCTS_PATH } from "@/lib/products";
import { cn } from "@/lib/utils";
import { ProductActions } from "./product-actions";
import { ProductLoader } from "./product-loader";
import { ProductPurchases } from "./product-purchases";
import { useIgvRate } from "./queries";

export function ProductDetail({ id }: { id: string }) {
  return (
    <>
      <BackLink href={PRODUCTS_PATH}>Productos</BackLink>
      <ProductLoader id={id}>{(product) => <ProductData product={product} />}</ProductLoader>
    </>
  );
}

function ProductData({ product }: { product: Product }) {
  const { session } = useWorkspace();
  const warning = costWarning(product, useIgvRate());
  const { lastCostPen, lastCostUsd, lastCostIgvRate } = product;
  return (
    <>
      <PageHeader
        title={product.name}
        description={`Código ${[product.sku, product.code].filter(Boolean).join(" · ")}`}
        actions={
          <>
            <Link
              href={`/inventory/stock/${product.id}`}
              className={cn(buttonVariants({ variant: "outline", size: "lg" }))}
            >
              Ver stock
            </Link>
            {canEditProducts(session) && !product.deletedAt ? <ProductActions product={product} /> : null}
          </>
        }
      />
      <div className="grid gap-4">
        {product.deletedAt ? (
          <Notice title="Está eliminado">
            Se eliminó el {formatLimaDateTime(product.deletedAt)}. Sus datos se conservan para el historial.
          </Notice>
        ) : product.active ? null : (
          <Notice title="Está desactivado">No se puede comprar ni vender mientras siga así.</Notice>
        )}
        {warning ? <Notice title="Precio bajo el costo">{warning}</Notice> : null}
        <div className="grid items-start gap-4 md:grid-cols-2 lg:grid-cols-3">
          <ItemSection title="Precio">
            <Item label="Precio de lista, con IGV">
              <span className="font-semibold text-lg text-primary tabular-nums">{formatPrice(product.listPrice)}</span>
            </Item>
            <Item label="Precio mínimo, con IGV">
              {product.minPrice ? <span className="tabular-nums">{formatPrice(product.minPrice)}</span> : null}
            </Item>
            <Item label="IGV">{IGV_TYPES[product.igvType]}</Item>
            {/* Missing for the roles that may not see it. */}
            {lastCostPen === undefined ? null : (
              <Item label="Último costo, con IGV">
                {lastCostPen || lastCostUsd ? (
                  <span className="tabular-nums">
                    {[
                      lastCostPen && formatWithIgv(lastCostPen, lastCostIgvRate ?? "0", "PEN"),
                      lastCostUsd && formatWithIgv(lastCostUsd, lastCostIgvRate ?? "0", "USD"),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                ) : (
                  "Todavía sin compras"
                )}
              </Item>
            )}
          </ItemSection>
          <ItemSection title="Códigos">
            <Item label="Código interno">{product.code}</Item>
            <Item label="Código comercial">{product.sku}</Item>
            <Item label="Código anterior">{product.previousCode}</Item>
            <Item label="Código de barras">{product.barcode}</Item>
            <Item label="Código de producto SUNAT">{product.sunatCode}</Item>
          </ItemSection>
          <ItemSection title="Clasificación">
            <Item label="Unidad">{product.unit.name}</Item>
            <Item label="Familia">{product.family?.name}</Item>
            <Item label="Grupo">{product.group?.name}</Item>
            <Item label="Marca">{product.brand?.name}</Item>
            <Item label="Proveedor habitual">{product.supplier?.name}</Item>
          </ItemSection>
        </div>
        <ProductPurchases product={product} />
      </div>
    </>
  );
}
