"use client";

import {
  formatPEN,
  formatSaleNoteNumber,
  formatUSD,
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
import { currentRequest, hasFreeLine } from "@/lib/pos/document";
import { useCatalogIndex, useDeactivated, useOnline, usePaymentMethods, useSyncState } from "@/lib/pos/hooks";
import { issueSaleNote } from "@/lib/pos/issue";
import { LIVE_MIN_LENGTH, liveHits } from "@/lib/pos/live-search";
import { parseSoles } from "@/lib/pos/money";
import type { PaymentCheck } from "@/lib/pos/payments";
import { appendSemanticHits, looksLikeBarcode, type SearchHit } from "@/lib/pos/search";
import { runSync } from "@/lib/pos/sync-engine";
import { isSearchable, lookupCode, useSourceSearch } from "@/lib/pos/use-live-search";
import { CartPanel } from "./cart-panel";
import { CustomerDialog } from "./customer-dialog";
import { PaymentDialog } from "./payment-dialog";
import { usePosSession } from "./pos-context";
import { usePrintNote } from "./print-provider";
import { ProductDialog } from "./product-dialog";
import { SaleDocumentPanels } from "./sale-document-panel";
import { useSaleDocuments } from "./sale-documents";
import { ScanStatus, SearchSourceStatus } from "./search-source-status";
import { formatSince, useNow } from "./sync-indicator";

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
  const [scanning, setScanning] = useState<string | null>(null);
  const [opened, setOpened] = useState<Product | null>(null);
  const { add: addDocument, clearPrinted, setBusy } = useSaleDocuments();
  const { unauthorized } = useSyncState();
  const deactivated = useDeactivated();
  /** Someone has to look at these before they have a document. */
  const needsReview = cartTotals(cart).total === 0 || hasFreeLine(cart.items);
  // A register that the server does not take cannot ask for it.
  const documentComesNow = online && !unauthorized && !deactivated && !needsReview;

  const working = query !== "" || scanning !== null || opened !== null || customerOpen || paymentOpen;
  useEffect(() => {
    setBusy(working);
    return () => setBusy(false);
  }, [working, setBusy]);

  const deferredQuery = useDeferredValue(query);
  const semantic = useSemanticIds(query, online);
  const copyHits = useMemo<SearchHit[]>(() => {
    if (!index) return [];
    const local = index.search(deferredQuery, bootstrap.synonyms);
    return semantic && semantic.query === deferredQuery ? appendSemanticHits(local, semantic.ids, index) : local;
  }, [index, deferredQuery, bootstrap.synonyms, semantic]);

  const total = cartTotals(cart).total;
  const trimmedQuery = query.trim();

  // Missing in bootstraps stored before the live search existed.
  const liveSettings = bootstrap.liveSearch ?? null;
  const sharedCatalogs = bootstrap.sharedCatalogs ?? false;
  const source = useSourceSearch(query, liveSettings);
  const hits = useMemo<SearchHit[]>(
    () => (source.status === "live" ? liveHits(source.products, trimmedQuery) : copyHits),
    [source.status, source.products, trimmedQuery, copyHits],
  );
  const now = useNow(30_000);
  const copyAge = liveSettings?.copySyncedAt ? formatSince(liveSettings.copySyncedAt, now) : null;

  function focusSearch() {
    searchRef.current?.focus();
  }

  function addToCart(product: Product, livePrice: boolean) {
    const line = cart.items.find((item) => item.productId === product.id);
    if (livePrice && line && line.unitPrice !== product.price) {
      toast.info(`${product.name}: ahora cuesta ${formatPEN(product.price)}.`);
    }
    dispatch({ type: "addProduct", id: newId(), product, livePrice });
  }

  /** A tap opens the product when there is more to know about it; otherwise it is added right away. */
  function selectHit(hit: SearchHit) {
    if (liveSettings || sharedCatalogs) setOpened(hit.product);
    else addSelected(hit.product, false);
  }

  function addSelected(product: Product, livePrice: boolean) {
    addToCart(product, livePrice);
    setOpened(null);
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

  /** The field is free again right away, so the next product can be scanned meanwhile. */
  async function addScanned(code: string) {
    if (!index) return;
    setQuery("");
    setFreePrice("");
    setScanning(code);
    const found = await lookupCode(code, index, liveSettings, online);
    setScanning((current) => (current === code ? null : current));
    if (found) {
      addToCart(found.product, found.live !== undefined);
      const stock = found.live?.stock ?? null;
      if (stock !== null && stock <= 0) {
        const others = found.live?.otherBranches;
        const place = others ? "tu sucursal" : liveSettings?.source;
        const elsewhere = others?.some((branch) => branch.stock > 0) ? " Otra sucursal sí tiene." : "";
        toast.warning(`${found.product.name}: sin stock en ${place}.${elsewhere}`);
      }
    } else {
      toast.error(`No se encontró el código ${code}.`);
      // Leave the code at hand to add it as a free item, unless the seller moved on.
      setQuery((current) => (current === "" ? code : current));
    }
  }

  // Barcode scanners type the code and press Enter.
  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      setQuery("");
      return;
    }
    if (event.key !== "Enter" || !index) return;
    event.preventDefault();
    // Read from the field: a scanner may be faster than the last render.
    const typed = event.currentTarget.value.trim();
    if (index.findExact(typed) || looksLikeBarcode(typed)) void addScanned(typed);
  }

  // `documents` is missing in bootstraps stored before it existed.
  const request = currentRequest(cart, bootstrap.documents ?? null);

  function openPayment() {
    // From here on the document on screen changes only by the seller, not by a sync with another default.
    if (request) dispatch({ type: "setRequest", request });
    setPaymentOpen(true);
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
      request: request && request.document !== "none" ? { ...request, document: request.document } : null,
    });
    // Same validation as the server, so a stored note is never rejected for its shape.
    if (!saleNoteInputSchema.safeParse({ ...draft, number: 1 }).success) {
      toast.error("La nota tiene datos inválidos. Revisa cantidades, precios y descuentos.");
      return;
    }
    const comesNow = documentComesNow;
    try {
      const note = await issueSaleNote(draft, {
        sellerName: seller.name,
        paymentMethodNames: Object.fromEntries(methods.map((method) => [method.id, method.name])),
        change: check.change,
      });
      setPaymentOpen(false);
      dispatch({ type: "clear" });
      toast.success(`Nota ${formatSaleNoteNumber(note.series, note.number)} emitida`);
      const { requestedDocument } = note;
      // The customer takes the boleta or factura. When it cannot come now, the note, which says what was asked for.
      if (requestedDocument && comesNow) addDocument({ ...note, requestedDocument }, seller.id);
      else {
        clearPrinted();
        print(note);
      }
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

        <SaleDocumentPanels onDone={focusSearch} />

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

        {liveSettings && scanning !== null && trimmedQuery === "" ? (
          <ScanStatus code={scanning} source={liveSettings.source} online={online} />
        ) : null}
        {liveSettings && trimmedQuery.length >= LIVE_MIN_LENGTH ? (
          <SearchSourceStatus
            status={source.status}
            source={liveSettings.source}
            query={trimmedQuery}
            count={hits.length}
            skipped={source.skipped > 0}
            copyAge={copyAge}
            online={online}
            onAsk={isSearchable(liveSettings) ? () => void source.ask() : null}
          />
        ) : null}

        <SearchResults index={index} query={trimmedQuery} hits={hits} onSelect={selectHit} />
      </section>

      <div className="lg:sticky lg:top-20 lg:self-start">
        <CartPanel onCheckout={openPayment} onEditCustomer={() => setCustomerOpen(true)} />
      </div>

      {cart.items.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-card/95 p-3 backdrop-blur lg:hidden">
          <Button className="h-14 w-full text-lg shadow-lg shadow-primary/25" onClick={openPayment}>
            Cobrar {formatPEN(total)} · {cart.items.length} {cart.items.length === 1 ? "ítem" : "ítems"}
          </Button>
        </div>
      )}

      <ProductDialog
        product={opened}
        settings={liveSettings}
        shared={sharedCatalogs}
        online={online}
        copyAge={copyAge}
        onClose={() => setOpened(null)}
        onAdd={addSelected}
      />
      <PaymentDialog
        open={paymentOpen}
        onOpenChange={setPaymentOpen}
        total={total}
        methods={methods}
        request={request}
        onRequestChange={(next) => dispatch({ type: "setRequest", request: next })}
        customer={cart.customer}
        hasFreeLine={needsReview}
        documentComesNow={documentComesNow}
        onConfirm={issue}
      />
      <CustomerDialog
        open={customerOpen}
        onOpenChange={setCustomerOpen}
        customer={cart.customer}
        findsName={Boolean(bootstrap.documents)}
        onSave={(customer) => dispatch({ type: "setCustomer", customer })}
      />
    </main>
  );
}

function SearchResults({
  index,
  query,
  hits,
  onSelect,
}: {
  index: ReturnType<typeof useCatalogIndex>;
  query: string;
  hits: SearchHit[];
  onSelect: (hit: SearchHit) => void;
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
      {hits.map((hit) => {
        const { product, match, live } = hit;
        return (
          <li key={product.id}>
            <button
              type="button"
              onClick={() => onSelect(hit)}
              className="flex h-full min-h-20 w-full flex-col items-start gap-1 rounded-xl border bg-card p-3 text-left shadow-xs transition-colors hover:border-primary/40 hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:translate-y-px data-[match=exact]:border-primary data-[match=exact]:bg-secondary/60"
              data-match={match}
            >
              <span className="flex w-full items-start justify-between gap-2">
                <span className="font-medium leading-snug">{product.name}</span>
                <span className="shrink-0 text-right tabular-nums">
                  <span className="block font-semibold text-primary">{formatPEN(product.price)}</span>
                  {/* Products stored before this field existed do not have it. */}
                  {product.priceUsd != null && (
                    <span className="block text-muted-foreground text-xs">Original {formatUSD(product.priceUsd)}</span>
                  )}
                </span>
              </span>
              <span className="flex flex-wrap items-center gap-1.5 text-muted-foreground text-xs">
                {match === "exact" && <Badge>Código exacto</Badge>}
                {match === "semantic" && (
                  <Badge variant="secondary">
                    <Sparkles aria-hidden />
                    Sugerido
                  </Badge>
                )}
                {live && live.stock !== null && (
                  <Badge className="bg-success/10 text-success tabular-nums">Stock {live.stock}</Badge>
                )}
                {[product.brand, product.sku, product.unit].filter(Boolean).join(" · ")}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
