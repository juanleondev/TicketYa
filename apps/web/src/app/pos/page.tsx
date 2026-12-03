"use client";

import { type Cents, computeSaleNoteTotals, formatPEN, newId, toCents } from "@ticketya/shared";
import { Minus, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { type LocalProduct, localDb } from "@/lib/local-db";
import { searchProducts } from "@/lib/search";

interface CartItem {
  id: string;
  productId: string | null;
  description: string;
  quantity: number;
  unitPrice: Cents;
  discount: Cents;
}

export default function PosPage() {
  const [products, setProducts] = useState<LocalProduct[]>([]);
  const [query, setQuery] = useState("");
  const [freePrice, setFreePrice] = useState("");
  const [cart, setCart] = useState<CartItem[]>([]);

  useEffect(() => {
    localDb.products.toArray().then(setProducts);
  }, []);

  const results = useMemo(() => searchProducts(products, query), [products, query]);
  const totals = computeSaleNoteTotals(cart);

  function addProduct(product: LocalProduct) {
    setCart((items) => [
      ...items,
      {
        id: newId(),
        productId: product.id,
        description: product.name,
        quantity: 1,
        unitPrice: product.price,
        discount: 0,
      },
    ]);
    setQuery("");
  }

  // Sellers can sell items that are not in the catalog: they are flagged for reconciliation.
  function addFreeItem() {
    const description = query.trim();
    const price = Number(freePrice.replace(",", "."));
    if (!description || !Number.isFinite(price) || price < 0) return;
    setCart((items) => [
      ...items,
      { id: newId(), productId: null, description, quantity: 1, unitPrice: toCents(price), discount: 0 },
    ]);
    setQuery("");
    setFreePrice("");
  }

  function changeQuantity(id: string, delta: number) {
    setCart((items) =>
      items.map((item) => (item.id === id ? { ...item, quantity: Math.max(1, item.quantity + delta) } : item)),
    );
  }

  return (
    <main className="grid min-h-dvh gap-4 p-4 lg:grid-cols-[1fr_420px]">
      <section className="flex flex-col gap-3">
        <Input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar por nombre, código o escanear…"
          className="h-14 text-lg"
          aria-label="Buscar producto"
        />

        {query.trim() !== "" && (
          <Card size="sm">
            <CardContent className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground text-sm">
                ¿No aparece? Agregar «{query.trim()}» como ítem libre a S/
              </span>
              <Input
                inputMode="decimal"
                value={freePrice}
                onChange={(e) => setFreePrice(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addFreeItem()}
                placeholder="0.00"
                className="w-28"
                aria-label="Precio del ítem libre"
              />
              <Button onClick={addFreeItem} disabled={freePrice.trim() === ""}>
                Agregar
              </Button>
            </CardContent>
          </Card>
        )}

        <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {results.map((product) => (
            <li key={product.id}>
              <button
                type="button"
                onClick={() => addProduct(product)}
                className="flex w-full flex-col items-start gap-1 rounded-lg border p-3 text-left hover:bg-muted"
              >
                <span className="font-medium">{product.name}</span>
                <span className="text-muted-foreground text-xs">
                  {[product.sku, product.brand].filter(Boolean).join(" · ")}
                </span>
                <span className="font-semibold">{formatPEN(product.price)}</span>
              </button>
            </li>
          ))}
        </ul>
        {products.length === 0 && (
          <p className="text-muted-foreground text-sm">
            El catálogo local está vacío. Sincroniza la caja para descargar productos.
          </p>
        )}
      </section>

      <Card className="lg:sticky lg:top-4 lg:self-start">
        <CardHeader>
          <CardTitle>Nota de venta</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {cart.length === 0 && <p className="text-muted-foreground text-sm">Agrega productos o ítems libres.</p>}
          {cart.map((item) => (
            <div key={item.id} className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{item.description}</p>
                <p className="text-muted-foreground text-xs">
                  {formatPEN(item.unitPrice)} {item.productId === null && <Badge variant="outline">Ítem libre</Badge>}
                </p>
              </div>
              <Button size="icon-lg" variant="outline" onClick={() => changeQuantity(item.id, -1)} aria-label="Restar">
                <Minus />
              </Button>
              <span className="w-8 text-center tabular-nums">{item.quantity}</span>
              <Button size="icon-lg" variant="outline" onClick={() => changeQuantity(item.id, 1)} aria-label="Sumar">
                <Plus />
              </Button>
              <Button
                size="icon-lg"
                variant="ghost"
                onClick={() => setCart((items) => items.filter((i) => i.id !== item.id))}
                aria-label="Quitar"
              >
                <Trash2 />
              </Button>
            </div>
          ))}
          <div className="flex items-center justify-between border-t pt-3 font-semibold text-lg">
            <span>Total</span>
            <span className="tabular-nums">{formatPEN(totals.total)}</span>
          </div>
          {/* TODO: payment methods, issue note into Dexie + outbox, print ticket. */}
          <Button size="lg" className="h-12 text-base" disabled={cart.length === 0}>
            Emitir nota de venta
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
