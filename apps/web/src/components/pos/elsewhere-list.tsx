"use client";

import { type ElsewhereProduct, formatPEN, formatUSD } from "@ticketya/shared";
import { Store } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { parseResponse, posApi } from "@/lib/api";

/** Longest wait: the other businesses' systems answer within their own timeout. */
const TIMEOUT_MS = 12_000;

type State = "loading" | "failed" | ElsewhereProduct[];

function useElsewhere(productId: string, online: boolean): State {
  const [state, setState] = useState<State>("loading");
  useEffect(() => {
    if (!online) return;
    setState("loading");
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(TIMEOUT_MS)]);
    parseResponse(
      posApi().api.v1.pos.products[":id"].elsewhere.$get({ param: { id: productId } }, { init: { signal } }),
    )
      .then((response) => setState(response.products))
      .catch(() => {
        if (!controller.signal.aborted) setState("failed");
      });
    return () => controller.abort();
  }, [productId, online]);
  return state;
}

/** The same or a similar product in the businesses that share their catalog. */
export function ElsewhereList({ productId, online }: { productId: string; online: boolean }) {
  const state = useElsewhere(productId, online);
  return (
    <section aria-label="En otros negocios" className="grid gap-2">
      <h3 className="flex items-center gap-2 font-medium text-base">
        <Store className="size-5 text-muted-foreground" aria-hidden />
        En otros negocios
      </h3>
      {Array.isArray(state) ? (
        <Results products={state} />
      ) : !online ? (
        <p className="text-muted-foreground">Necesitas conexión para ver qué tienen otros negocios.</p>
      ) : state === "loading" ? (
        <div className="grid gap-2" aria-hidden>
          <Skeleton className="h-14 rounded-lg" />
          <Skeleton className="h-14 rounded-lg" />
        </div>
      ) : (
        <p className="text-muted-foreground">No se pudo consultar a los otros negocios.</p>
      )}
    </section>
  );
}

function Results({ products }: { products: ElsewhereProduct[] }) {
  if (products.length === 0) {
    return <p className="text-muted-foreground">Ningún negocio enlazado tiene este producto o uno parecido.</p>;
  }
  return (
    <ul className="grid gap-2">
      {products.map((item, position) => (
        // The other business's ids are not shared; the list never reorders.
        // biome-ignore lint/suspicious/noArrayIndexKey: static list.
        <li key={position} className="flex items-start justify-between gap-3 rounded-lg border p-3">
          <span className="min-w-0">
            <span className="block font-medium leading-snug">{item.name}</span>
            <span className="mt-1 flex flex-wrap items-center gap-1.5 text-muted-foreground text-xs">
              <Badge variant={item.match === "same" ? "default" : "secondary"}>
                {item.match === "same" ? "Mismo producto" : "Parecido"}
              </Badge>
              {[item.businessName, item.brand].filter(Boolean).join(" · ")}
            </span>
          </span>
          <span className="shrink-0 text-right tabular-nums">
            <span className="block font-semibold">{formatPEN(item.price)}</span>
            {item.priceUsd !== null && (
              <span className="block text-muted-foreground text-xs">Original {formatUSD(item.priceUsd)}</span>
            )}
            <span className="block text-muted-foreground text-xs">
              {item.stock === null ? "Stock sin confirmar" : `Stock ${item.stock.toLocaleString("es-PE")}`}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}
