"use client";

import { Combobox } from "@base-ui/react/combobox";
import { useQuery } from "@tanstack/react-query";
import type { ProductStock } from "@ticketya/erp-api/schemas/stock";
import { SearchIcon } from "lucide-react";
import { type Ref, useEffect, useState } from "react";
import { useWorkspace } from "@/components/shell/workspace";
import { Input } from "@/components/ui/input";
import { apiErrorMessage, parseResponse } from "@/lib/api";

const codesOf = ({ product }: ProductStock) => [product.code, product.sku].filter(Boolean).join(" · ");

/**
 * Finds a product with stock and gives it to `onPick`, with what every warehouse has. It stays empty for
 * the next one. A barcode reader works too: it types the code and presses Enter before the answer comes,
 * and the only product found is taken.
 */
export function ProductSearch({
  id,
  onPick,
  disabled,
  ref,
}: {
  id: string;
  onPick: (product: ProductStock) => void;
  disabled?: boolean;
  ref?: Ref<HTMLInputElement>;
}) {
  const { api } = useWorkspace();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  // What is asked to the API: the text, a moment after the last key or at once with Enter.
  const [query, setQuery] = useState("");
  const [entered, setEntered] = useState(false);
  const typed = text.trim();
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed), 250);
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

  function pick(product: ProductStock) {
    setText("");
    setQuery("");
    setOpen(false);
    setEntered(false);
    onPick(product);
  }

  // Enter came before the answer. With several, they choose.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the answer arrives.
  useEffect(() => {
    if (!entered || loading) return;
    setEntered(false);
    if (found.length === 1 && found[0]) pick(found[0]);
  }, [entered, loading]);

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
        if (reason === "item-press" && product) pick(product);
      }}
      inputValue={text}
      onInputValueChange={(next, { reason }) => {
        // Base UI also writes here on its own, such as on leaving the field.
        if (reason !== "input-change") return;
        setEntered(false);
        setText(next);
      }}
      open={open && typed !== ""}
      onOpenChange={setOpen}
      items={found}
      filteredItems={found}
      itemToStringLabel={({ product }) => product.name}
      autoHighlight
      openOnInputClick={false}
      disabled={disabled}
    >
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
          render={<Input className="h-11 pl-8" />}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !typed || (!loading && found.length > 0)) return;
            // Not to the next field: it is still searching, or found nothing.
            event.preventDefault();
            setQuery(typed);
            setEntered(true);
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
