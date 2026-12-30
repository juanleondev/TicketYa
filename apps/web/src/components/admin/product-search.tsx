"use client";

import { useQuery } from "@tanstack/react-query";
import { type AdminProduct, formatPEN } from "@ticketya/shared";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { adminApi, parseResponse } from "@/lib/api";
import { EmptyState, ErrorState, LoadingRows } from "./common";

export function useDebounced<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/** Catalog search box + result list (FTS5 plus semantic matches when available). */
export function ProductSearch({
  initialQuery = "",
  onSelect,
  actionLabel,
}: {
  initialQuery?: string;
  onSelect?: (product: AdminProduct) => void;
  actionLabel?: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const q = useDebounced(query.trim());
  const results = useQuery({
    queryKey: ["admin", "products", q],
    queryFn: () => parseResponse(adminApi.api.v1.admin.products.$get({ query: { q, limit: "20" } })),
    placeholderData: (previous) => previous,
    // Another source of the catalog, or a sync, may have changed it since the tab was last opened.
    staleTime: 0,
  });

  return (
    <div className="grid gap-3">
      <Input
        type="search"
        aria-label="Buscar producto"
        placeholder="Buscar por nombre, marca, categoría, SKU o código de barras"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className="h-10"
      />
      {results.isPending ? <LoadingRows rows={3} /> : null}
      {results.isError ? <ErrorState error={results.error} onRetry={() => results.refetch()} /> : null}
      {results.data && results.data.products.length === 0 ? (
        <EmptyState
          title="Sin resultados"
          description="Prueba con otras palabras o revisa que el catálogo esté sincronizado."
        />
      ) : null}
      {results.data && results.data.products.length > 0 ? (
        <ul className="grid max-h-80 gap-1 overflow-y-auto">
          {results.data.products.map((product) => (
            <li key={product.id} className="flex items-center justify-between gap-3 rounded-lg border p-2">
              <div className="min-w-0">
                <p className="truncate font-medium text-sm">{product.name}</p>
                <p className="truncate text-muted-foreground text-xs">
                  {[product.brand, product.category, product.sku].filter(Boolean).join(" · ") || "Sin detalles"}
                </p>
                <div className="mt-1 flex gap-1">
                  {product.match === "semantic" ? <Badge variant="outline">Sugerido</Badge> : null}
                  {product.active ? null : <Badge variant="secondary">Inactivo</Badge>}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <span className="tabular-nums text-sm">{formatPEN(product.price)}</span>
                {onSelect ? (
                  <button
                    type="button"
                    className="h-8 rounded-lg border bg-background px-3 text-sm hover:bg-muted"
                    onClick={() => onSelect(product)}
                  >
                    {actionLabel ?? "Elegir"}
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {results.data && !results.data.semanticAvailable && q.length > 0 ? (
        <p className="text-muted-foreground text-xs">La búsqueda por significado no está disponible en este entorno.</p>
      ) : null}
    </div>
  );
}
