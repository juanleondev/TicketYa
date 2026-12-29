"use client";

import type { AdminStore } from "@ticketya/shared";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Field } from "./common";
import { useStores } from "./queries";

/**
 * Stores to filter by, deactivated ones included because their history stays.
 * Empty for a business with one store, which sees no store filter, column or totals.
 */
export function useStoreOptions(): AdminStore[] {
  const stores = useStores().data?.stores ?? [];
  return stores.length > 1 ? stores : [];
}

export function StoreFilter({
  id,
  stores,
  value,
  onChange,
}: {
  id: string;
  stores: AdminStore[];
  value: string;
  onChange: (storeId: string) => void;
}) {
  return (
    <Field label="Tienda" htmlFor={id}>
      <NativeSelect id={id} className="w-full" value={value} onChange={(e) => onChange(e.target.value)}>
        <NativeSelectOption value="">Todas</NativeSelectOption>
        {stores.map((store) => (
          <NativeSelectOption key={store.id} value={store.id}>
            {store.active ? store.name : `${store.name} (desactivada)`}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  );
}
