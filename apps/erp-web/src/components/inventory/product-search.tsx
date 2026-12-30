"use client";

import { Combobox } from "@base-ui/react/combobox";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProductStock } from "@ticketya/erp-api/schemas/stock";
import { SearchIcon } from "lucide-react";
import { type ComponentProps, type RefObject, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiErrorMessage, parseResponse, shouldRetry } from "@/lib/api";

const codesOf = ({ product }: ProductStock) => [product.code, product.sku].filter(Boolean).join(" · ");

/** From the last key until it searches. */
const SEARCH_DELAY = 250;

/**
 * Finds a product with stock and gives it to `onPick`, with what every warehouse has. It stays empty for
 * the next one. A barcode reader works too: it types the code and presses Enter before the answer comes.
 * The field is free again at once for the next code, and the product with exactly that code is taken, with
 * `scanned`. A code that is not taken is always said: nobody looks at the screen while reading them.
 */
export function ProductSearch({
  id,
  onPick,
  onBusy,
  disabled,
  ref,
  ...aria
}: {
  id: string;
  /** `false` when it could not take the reading: its code is said too. */
  onPick: (product: ProductStock, scanned: boolean) => unknown;
  /** Whether codes are waiting for their answer: what is saved then would be without them. */
  onBusy?: (busy: boolean) => void;
  disabled?: boolean;
  ref: RefObject<HTMLInputElement | null>;
} & Pick<ComponentProps<"input">, "aria-invalid" | "aria-describedby">) {
  const { api } = useWorkspace();
  const client = useQueryClient();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  // What is asked to the API: the text, a moment after the last key or at once with Enter.
  const [query, setQuery] = useState("");
  // How many codes wait for their answer, and those that did not end in a product.
  const waiting = useRef(0);
  const [missed, setMissed] = useState<string[]>([]);
  const typedAt = useRef(0);
  const marked = useRef<ProductStock | null>(null);
  // The missed one that went back to the field, for them to search it.
  const returned = useRef<string | null>(null);
  const typed = text.trim();
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed), SEARCH_DELAY);
    return () => clearTimeout(timer);
  }, [typed]);

  const search = useQuery({
    queryKey: ["product-search", query],
    queryFn: async () => (await parseResponse(api.stock.$get({ query: { q: query, pageSize: "20" } }))).stock,
    enabled: query !== "",
    // It shows what there is, which changes with every sale.
    staleTime: 5_000,
  });
  const loading = typed !== query || search.isFetching;
  const found = typed && !loading && search.data ? search.data : [];

  /** With the text of the next search, or nothing. */
  function restart(next: string) {
    setText(next);
    setQuery(next);
    setOpen(next !== "");
  }
  function choose(product: ProductStock) {
    const code = returned.current;
    returned.current = null;
    const taken = onPick(product, false) !== false;
    if (code && taken) {
      setMissed((codes) => {
        const last = codes.lastIndexOf(code);
        return codes.filter((_, index) => index !== last);
      });
    }
    restart("");
  }

  async function read(code: string) {
    restart("");
    returned.current = null;
    waiting.current += 1;
    onBusy?.(true);
    const found = await client
      .fetchQuery({
        queryKey: ["product-code", code],
        queryFn: async () => (await parseResponse(api.stock.$get({ query: { code, pageSize: "2" } }))).stock,
        staleTime: 0,
        retry: shouldRetry,
      })
      .catch(() => []);
    waiting.current -= 1;
    if (waiting.current === 0) onBusy?.(false);
    const [product, another] = found;
    if (product && !another && onPick(product, true) !== false) return;
    // Once for each reading, though a later one of the same code works: that unit is still missing.
    setMissed((codes) => [...codes, code]);
    // It may be a name typed by hand.
    const input = ref.current;
    if (waiting.current > 0 || !input || input.value !== "" || document.activeElement !== input) return;
    returned.current = code;
    // Selected at once, so that the next code replaces it and loses no key.
    flushSync(() => restart(code));
    input.select();
  }

  const message = () => {
    if (!typed) return null;
    if (loading) return "Buscando…";
    if (search.isError) return apiErrorMessage(search.error);
    return found.length === 0 ? "Ningún producto coincide." : null;
  };

  return (
    <Combobox.Root<ProductStock>
      value={null}
      onValueChange={(product, { reason }) => {
        if (reason === "item-press" && product) choose(product);
      }}
      inputValue={text}
      onInputValueChange={(next, { reason }) => {
        // Base UI also writes here on its own, such as on leaving the field.
        if (reason !== "input-change") return;
        // Some keyboards write the same again before Enter.
        if (next === text) return;
        typedAt.current = performance.now();
        // Another text: what was missed is still missing.
        returned.current = null;
        setText(next);
      }}
      open={open && typed !== ""}
      onOpenChange={setOpen}
      items={found}
      filteredItems={found}
      itemToStringLabel={({ product }) => product.name}
      autoHighlight
      onItemHighlighted={(item) => {
        marked.current = item ?? null;
      }}
      openOnInputClick={false}
      disabled={disabled}
    >
      {/* Above: the list opens below the field. */}
      {missed.length > 0 ? (
        <div role="alert" className="flex items-center justify-between gap-2 text-destructive text-sm">
          <p className="min-w-0 break-words">Sin agregar: {missed.join(", ")}</p>
          <Button
            type="button"
            variant="ghost"
            className="h-11 lg:h-9"
            onClick={() => {
              setMissed([]);
              ref.current?.focus();
            }}
          >
            Entendido
          </Button>
        </div>
      ) : null}
      <div className="relative">
        <SearchIcon
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Combobox.Input
          id={id}
          ref={ref}
          placeholder="Escribe el nombre o lee el código"
          autoComplete="off"
          maxLength={100}
          {...aria}
          render={<Input className="h-11 pl-8" />}
          onKeyDown={(event) => {
            // From the field: a reader may be faster than the last render.
            const code = event.currentTarget.value.trim();
            if (event.key !== "Enter" || !code) return;
            // Neither to the next field, nor closing the list.
            event.preventDefault();
            event.preventBaseUIHandler();
            // No list for a new text is there this soon, so it is a reader, or someone who did not wait for it.
            const back = code === returned.current;
            const byHand = back || (code === typed && performance.now() - typedAt.current >= SEARCH_DELAY);
            const chosen = marked.current ?? found[0];
            if (byHand && chosen && found.includes(chosen)) return open ? choose(chosen) : setOpen(true);
            if (back) {
              if (search.isError) search.refetch();
              return;
            }
            read(code);
          }}
        />
      </div>
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} className="z-50 w-(--anchor-width) min-w-64">
          <Combobox.Popup className="max-h-72 overflow-y-auto overscroll-contain rounded-lg bg-popover p-1 text-popover-foreground text-sm shadow-md ring-1 ring-foreground/10">
            <Combobox.Empty className="px-2 py-2 text-muted-foreground empty:hidden">{message()}</Combobox.Empty>
            <Combobox.List>
              {(item: ProductStock) => (
                <Combobox.Item
                  key={item.product.id}
                  value={item}
                  className="grid min-h-11 cursor-default content-center rounded-md px-2 py-1 outline-none data-highlighted:bg-secondary data-highlighted:text-secondary-foreground"
                >
                  <span>{item.product.name}</span>
                  <span className="text-muted-foreground text-xs tabular-nums">{codesOf(item)}</span>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
