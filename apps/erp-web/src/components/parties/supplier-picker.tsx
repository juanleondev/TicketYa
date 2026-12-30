"use client";

import { Combobox } from "@base-ui/react/combobox";
import { useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useWorkspace } from "@/components/shell/workspace";
import { Input } from "@/components/ui/input";
import { apiErrorMessage, parseResponse } from "@/lib/api";

export interface Supplier {
  id: string;
  name: string;
}

const MAX = 20;
const NOT_CHOSEN = "Elige el proveedor de la lista.";

/**
 * Finds a supplier by name or document. As in `DistrictInput`, text that was not chosen from the list stays
 * there and makes the field invalid: dropping it would save the previous supplier, or none. Emptying the
 * field leaves it without any.
 */
export function SupplierPicker({
  id,
  value,
  onChange,
}: {
  id: string;
  value: Supplier | null;
  onChange: (supplier: Supplier | null) => void;
}) {
  const { api } = useWorkspace();
  const [open, setOpen] = useState(false);
  // What is being typed, until one of the list is chosen.
  const [typed, setTyped] = useState<string | null>(null);
  const [left, setLeft] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const highlighted = useRef<Supplier | undefined>(undefined);
  // The API takes 100 characters, and a name can be longer.
  const words = (typed ?? "").trim().slice(0, 100).trim();
  const [q, setQ] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQ(words), 300);
    return () => clearTimeout(timer);
  }, [words]);
  useEffect(() => {
    input.current?.setCustomValidity(typed === null ? "" : NOT_CHOSEN);
  }, [typed]);
  const search = useQuery({
    queryKey: ["supplier-picker", q],
    queryFn: async () => {
      const json = { role: "supplier" as const, q, page: 1, pageSize: MAX };
      return (await parseResponse(api.parties.search.$post({ json }))).parties;
    },
    enabled: open,
    // One registered a moment ago has to be found.
    staleTime: 0,
  });
  const choose = (next: Supplier | null) => {
    setTyped(null);
    onChange(next);
  };
  // Never those of the previous words: Enter would choose one of them.
  const settled = q === words && !search.isFetching;
  const found = settled && !search.isError ? (search.data ?? []) : [];
  const status = search.isError
    ? apiErrorMessage(search.error)
    : !settled
      ? "Buscando…"
      : found.length === 0
        ? q
          ? "No hay proveedores con ese nombre o documento."
          : "Todavía no hay proveedores."
        : found.length === MAX
          ? `Los primeros ${MAX}. Escribe más para encontrar otros.`
          : null;
  const wrong = left && typed !== null;
  return (
    <Combobox.Root<Supplier>
      items={found}
      filter={null}
      value={value}
      autoHighlight
      onItemHighlighted={(item) => {
        highlighted.current = item;
      }}
      onValueChange={(next, { reason }) => {
        if (reason === "item-press" || reason === "clear-press") choose(next);
      }}
      open={open}
      onOpenChange={setOpen}
      // With nothing typed it opens with all of them, although the name of the chosen one is in the field.
      inputValue={typed ?? value?.name ?? ""}
      onInputValueChange={(text, { reason }) => {
        if (reason === "clear-press") setTyped(null);
        // Base UI also writes here on its own, such as on leaving the field.
        if (reason !== "input-change") return;
        setLeft(false);
        if (text.trim()) setTyped(text);
        else choose(null);
      }}
      itemToStringLabel={({ name }) => name}
      isItemEqualToValue={(a, b) => a.id === b.id}
    >
      <div className="relative">
        <Combobox.Input
          id={id}
          ref={input}
          placeholder="Busca por nombre o RUC"
          aria-invalid={wrong || undefined}
          aria-describedby={wrong ? `${id}-error` : undefined}
          onFocus={(event) => event.currentTarget.select()}
          onBlur={() => setLeft(true)}
          onKeyDown={(event) => {
            const { key } = event;
            if (key === "Escape") {
              // Base UI would take the supplier away. First back to it.
              event.preventBaseUIHandler();
              if (open || typed !== null) event.stopPropagation();
              setOpen(false);
              setTyped(null);
              return;
            }
            if (typed === null) return;
            const item = found.find((supplier) => supplier.id === highlighted.current?.id);
            const saves = key === "Enter" && (event.ctrlKey || event.metaKey);
            if (item && (saves || (key === "Tab" && !event.shiftKey))) {
              if (saves) event.preventBaseUIHandler();
              // Now: the form reads it in this same key.
              flushSync(() => {
                choose(item);
                setOpen(false);
              });
            } else if (key === "Enter" && !item) {
              // Nothing to choose yet: the list stays open, and the form where it is.
              event.preventDefault();
              event.preventBaseUIHandler();
              if (settled) setLeft(true);
            }
          }}
          render={<Input autoComplete="off" className="h-11 pr-9 lg:h-9" />}
        />
        <Combobox.Clear
          aria-label="Quitar el proveedor"
          className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-muted-foreground hover:text-foreground"
        >
          <XIcon className="size-4" aria-hidden />
        </Combobox.Clear>
      </div>
      {wrong ? (
        <p id={`${id}-error`} role="alert" className="text-destructive text-xs">
          {NOT_CHOSEN}
        </p>
      ) : null}
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} className="z-50">
          <Combobox.Popup className="max-h-72 w-(--anchor-width) overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground text-sm shadow-sm">
            <Combobox.Status className="px-2 py-1.5 text-muted-foreground empty:hidden">{status}</Combobox.Status>
            <Combobox.List>
              {(supplier: Supplier & { docNumber: string }) => (
                <Combobox.Item
                  key={supplier.id}
                  value={supplier}
                  className="flex min-h-11 cursor-default flex-col justify-center rounded-md px-2 py-1 outline-none data-highlighted:bg-muted lg:min-h-9"
                >
                  <span className="wrap-anywhere">{supplier.name}</span>
                  <span className="text-muted-foreground text-xs tabular-nums">{supplier.docNumber}</span>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
