"use client";

import { Combobox } from "@base-ui/react/combobox";
import { useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useWorkspace } from "@/components/shell/workspace";
import { Input } from "@/components/ui/input";
import { apiErrorMessage, parseResponse } from "@/lib/api";

export interface Supplier {
  id: string;
  name: string;
}

const MAX = 20;

/** Finds a supplier by name or document. What is typed without choosing one is not kept. */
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
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);
  const search = useQuery({
    queryKey: ["supplier-picker", q],
    queryFn: async () => {
      const json = { role: "supplier" as const, q, page: 1, pageSize: MAX };
      return (await parseResponse(api.parties.search.$post({ json }))).parties;
    },
    enabled: open,
  });
  // Never those of the previous words: Enter would choose one of them.
  const settled = q === typed.trim() && !search.isFetching;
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
  return (
    <Combobox.Root<Supplier>
      items={found}
      filter={null}
      value={value}
      autoHighlight
      // Emptying the field is how people start another search: only the button leaves it without one.
      onValueChange={(next, { reason }) => {
        if (next || reason === "clear-press") onChange(next);
      }}
      onOpenChange={(next) => {
        setOpen(next);
        // It opens with all of them, although the name of the chosen one is in the field.
        if (!next) setTyped("");
      }}
      onInputValueChange={(text, details) => {
        if (details.reason === "input-change") setTyped(text);
        // Escape would empty the field of a supplier that is still chosen.
        if (details.reason === "escape-key" && value) details.cancel();
      }}
      itemToStringLabel={({ name }) => name}
      isItemEqualToValue={(a, b) => a.id === b.id}
    >
      <div className="relative">
        <Combobox.Input
          id={id}
          placeholder="Busca por nombre o RUC"
          // Enter chooses, and never saves the form around it.
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            // Nothing to choose yet: the list stays open.
            if (!event.currentTarget.getAttribute("aria-activedescendant")) event.preventBaseUIHandler();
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
