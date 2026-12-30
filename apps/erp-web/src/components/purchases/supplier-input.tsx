"use client";

import type { Party } from "@ticketya/erp-api/schemas/parties";
import type { ComponentProps } from "react";
import { SearchInput } from "@/components/form/search-input";
import { useWorkspace } from "@/components/shell/workspace";
import { parseResponse } from "@/lib/api";

/** `supplierCurrency`: the one it invoices in, when it is known. */
export type Supplier = Pick<Party, "id" | "name" | "docNumber"> & Partial<Pick<Party, "supplierCurrency">>;

/** A supplier, found by name or RUC. */
export function SupplierInput(
  props: Omit<ComponentProps<typeof SearchInput<Supplier>>, "queryKey" | "search" | "children" | "empty">,
) {
  const { api } = useWorkspace();
  return (
    <SearchInput<Supplier>
      placeholder="Nombre o RUC"
      {...props}
      queryKey="suppliers"
      search={async (q) => {
        const json = { q, role: "supplier", page: "1", pageSize: "20" } as const;
        return (await parseResponse(api.parties.search.$post({ json }))).parties;
      }}
      empty="Ningún proveedor coincide."
    >
      {({ name, docNumber }) => (
        <span className="min-w-0">
          <span className="block truncate">{name}</span>
          <span className="block text-muted-foreground text-xs tabular-nums">{docNumber}</span>
        </span>
      )}
    </SearchInput>
  );
}
