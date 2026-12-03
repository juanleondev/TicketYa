"use client";

import {
  formatPEN,
  formatSaleNoteNumber,
  newId,
  type PosBootstrapResponse,
  type Product,
  saleNoteInputSchema,
} from "@ticketya/shared";
import { LoaderCircle, PackageSearch, ScanBarcode, Search, Sparkles, X } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { posApi } from "@/lib/api";
import { buildSaleNoteDraft, cartTotals } from "@/lib/pos/cart";
import { useCatalogIndex, useOnline, usePaymentMethods } from "@/lib/pos/hooks";
import { issueSaleNote } from "@/lib/pos/issue";
import { parseSoles } from "@/lib/pos/money";
import type { PaymentCheck } from "@/lib/pos/payments";
import { appendSemanticHits, looksLikeBarcode, type SearchHit } from "@/lib/pos/search";
import { runSync } from "@/lib/pos/sync-engine";
import { CartPanel } from "./cart-panel";
import { CustomerDialog } from "./customer-dialog";
import { PaymentDialog } from "./payment-dialog";
import { usePosSession } from "./pos-context";
import { usePrintNote } from "./print-provider";

type Bootstrap = Omit<PosBootstrapResponse, "sellers" | "paymentMethods">;

const SEMANTIC_MIN_LENGTH = 3;
const SEMANTIC_DEBOUNCE_MS = 300;

/** Online semantic matches for `query`, debounced; empty offline or when unavailable. */
function useSemanticIds(query: string, enabled: boolean): { query: string; ids: string[] } | null {
  const [result, setResult] = useState<{ query: string; ids: string[] } | null>(null);
  useEffect(() => {
    const q = query.trim();
    if (!enabled || q.length < SEMANTIC_MIN_LENGTH || looksLikeBarcode(q)) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await posApi().api.v1.pos.search.$get(
          { query: { q } },
          { init: { signal: controller.signal } },
        );
        if (!response.ok) return;
        const data = await response.json();
        if (data.available) setResult({ query, ids: data.productIds });
      } catch {
        // Offline or aborted: local results are enough.
      }
    }, SEMANTIC_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, enabled]);
  return result;
}

export function SaleScreen({ bootstrap }: { bootstrap: Bootstrap }) {
  const { seller, cart, dispatch } = usePosSession();
  const print = usePrintNote();
  const index = useCatalogIndex();
  const methods = usePaymentMethods() ?? [];
  const online = useOnline();
  const searchRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState("");
  const [freePrice, setFreePrice] = useState("");
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [customerOpen, setCustomerOpen] = useState(false);

  const deferredQuery = useDeferredValue(query);
  const semantic = useSemanticIds(query, online);
  const hits = useMemo<SearchHit[]>(() => {
    if (!index) return [];
    const local = index.search(deferredQuery, bootstrap.synonyms);
    return semantic && semantic.query === deferredQuery ? appendSemanticHits(local, semantic.ids, index) : local;
  }, [index, deferredQuery, bootstrap.synonyms, semantic]);

  const total = cartTotals(cart).total;
  const trimmedQuery = query.trim();

  function focusSearch() {
    searchRef.current?.focus();
  }

  function addProduct(product: Product) {
    dispatch({ type: "addProduct", id: newId(), product });
    setQuery("");
    setFreePrice("");
    focusSearch();
  }

  function addFreeItem(event: FormEvent) {
    event.preventDefault();
    const price = parseSoles(freePrice);
    if (trimmedQuery === "") return;
    if (price === null) {
      toast.error("Ingresa un precio válido para el ítem libre.");
      return;
    }
    dispatch({ type: "addFree", id: newId(), description: trimmedQuery.slice(0, 300), unitPrice: price });
    setQuery("");
    setFreePrice("");
    focusSearch();
  }

  // Barcode scanners type the code and press Enter.
  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      setQuery("");
      return;
    }
    if (event.key !== "Enter" || !index) return;
    event.preventDefault();
    const exact = index.findExact(query);
    if (exact) addProduct(exact);
    else if (looksLikeBarcode(query)) {
      toast.error(`No se encontró el código ${query.trim()}.`);
      event.currentTarget.select();
    }
  }

  async function issue(check: PaymentCheck) {
    if (!seller) return;
    const draft = buildSaleNoteDraft(cart, {
      storeId: bootstrap.store.id,
      registerId: bootstrap.register.id,
      series: bootstrap.register.series,
      sellerId: seller.id,
      payments: check.payments.map((payment) => ({ id: newId(), ...payment })),
      tendered: check.tendered,
      issuedAt: new Date().toISOString(),
      newId,
    });
    // Same validation as the server, so a stored note is never rejected for its shape.
    if (!saleNoteInputSchema.safeParse({ ...draft, number: 1 }).success) {
      toast.error("La nota tiene datos inválidos. Revisa cantidades, precios y descuentos.");
      return;
    }
    try {
      const note = await issueSaleNote(draft, {
        sellerName: seller.name,
        paymentMethodNames: Object.fromEntries(methods.map((method) => [method.id, method.name])),
        change: check.change,
      });
      setPaymentOpen(false);
      dispatch({ type: "clear" });
      toast.success(`Nota ${formatSaleNoteNumber(note.series, note.number)} emitida`);
      print(note);
      void runSync();
      focusSearch();
    } catch (error) {
      console.error(error);
      toast.error("No se pudo guardar la nota en este dispositivo. Inténtalo de nuevo.");
    }
  }

  return (
    <main className="grid flex-1 gap-4 p-4 pb-28 lg:grid-cols-[1fr_26rem] lg:pb-4">
      <section className="flex min-w-0 flex-col gap-3" aria-label="Buscar productos">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            ref={searchRef}
            autoFocus
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onSearchKeyDown}
            placeholder="Buscar por nombre, marca o código, o escanear…"
            className="h-14 rounded-xl bg-card pr-12 pl-12 text-lg shadow-sm md:text-lg"
            aria-label="Buscar producto"
          />
          {query !== "" && (
            <Button
              variant="ghost"
              size="icon-lg"
              className="absolute top-1/2 right-2 size-10 -translate-y-1/2"
              onClick={() => {
                setQuery("");
                focusSearch();
              }}
              aria-label="Limpiar búsqueda"
            >
              <X />
            </Button>
          )}
        </div>

        {trimmedQuery !== "" && (
          <form
            onSubmit={addFreeItem}
            className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed bg-muted/40 p-3"
          >
            <span className="min-w-0 flex-1 text-muted-foreground text-sm">
              ¿No aparece? Agregar «<span className="text-foreground">{trimmedQuery}</span>» como ítem libre a S/
            </span>
            <Input
              inputMode="decimal"
              autoComplete="off"
              value={freePrice}
              onChange={(event) => setFreePrice(event.target.value)}
              placeholder="0.00"
              className="h-11 w-28 bg-background text-right text-base tabular-nums"
              aria-label="Precio del ítem libre"
            />
            <Button type="submit" className="h-11 px-4" disabled={freePrice.trim() === ""}>
              Agregar
            </Button>
          </form>
        )}

        <SearchResults index={index} query={trimmedQuery} hits={hits} onAdd={addProduct} />
      </section>

      <div className="lg:sticky lg:top-20 lg:self-start">
        <CartPanel onCheckout={() => setPaymentOpen(true)} onEditCustomer={() => setCustomerOpen(true)} />
      </div>

      {cart.items.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-card/95 p-3 backdrop-blur lg:hidden">
          <Button className="h-14 w-full text-lg shadow-lg shadow-primary/25" onClick={() => setPaymentOpen(true)}>
            Cobrar {formatPEN(total)} · {cart.items.length} {cart.items.length === 1 ? "ítem" : "ítems"}
          </Button>
        </div>
      )}

      <PaymentDialog
        open={paymentOpen}
        onOpenChange={setPaymentOpen}
        total={total}
        methods={methods}
        onConfirm={issue}
      />
      <CustomerDialog
        open={customerOpen}
        onOpenChange={setCustomerOpen}
        customer={cart.customer}
        onSave={(customer) => dispatch({ type: "setCustomer", customer })}
      />
    </main>
  );
}

function SearchResults({
  index,
  query,
  hits,
  onAdd,
}: {
  index: ReturnType<typeof useCatalogIndex>;
  query: string;
  hits: SearchHit[];
  onAdd: (product: Product) => void;
}) {
  if (!index) {
    return (
      <p className="flex items-center gap-2 p-4 text-muted-foreground">
        <LoaderCircle className="size-5 animate-spin" aria-hidden />
        Cargando catálogo…
      </p>
    );
  }

  if (query === "") {
    return (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card/60 p-10 text-center text-muted-foreground">
        <span className="flex size-16 items-center justify-center rounded-full bg-secondary text-primary">
          <ScanBarcode className="size-8" aria-hidden />
        </span>
        {index.size === 0 ? (
          <p>El catálogo aún no se ha descargado. Se sincronizará automáticamente cuando haya conexión.</p>
        ) : (
          <p>
            Escribe para buscar o escanea un código de barras.
            <br />
            <span className="text-sm">{index.size.toLocaleString("es-PE")} productos disponibles sin conexión.</span>
          </p>
        )}
      </div>
    );
  }

  if (hits.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 p-8 text-center text-muted-foreground">
        <PackageSearch className="size-10" aria-hidden />
        <p>No hay productos para «{query}». Puedes agregarlo como ítem libre.</p>
      </div>
    );
  }

  return (
    <ul className="grid gap-2 sm:grid-cols-2 2xl:grid-cols-3" aria-label="Resultados">
      {hits.map(({ product, match }) => (
        <li key={product.id}>
          <button
            type="button"
            onClick={() => onAdd(product)}
            className="flex h-full min-h-20 w-full flex-col items-start gap-1 rounded-xl border bg-card p-3 text-left shadow-xs transition-colors hover:border-primary/40 hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:translate-y-px data-[match=exact]:border-primary data-[match=exact]:bg-secondary/60"
            data-match={match}
          >
            <span className="flex w-full items-start justify-between gap-2">
              <span className="font-medium leading-snug">{product.name}</span>
              <span className="shrink-0 font-semibold text-primary tabular-nums">{formatPEN(product.price)}</span>
            </span>
            <span className="flex flex-wrap items-center gap-1.5 text-muted-foreground text-xs">
              {match === "exact" && <Badge>Código exacto</Badge>}
              {match === "semantic" && (
                <Badge variant="secondary">
                  <Sparkles aria-hidden />
                  Sugerido
                </Badge>
              )}
              {[product.brand, product.sku, product.unit].filter(Boolean).join(" · ")}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
