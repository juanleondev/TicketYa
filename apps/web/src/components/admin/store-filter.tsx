"use client";

import type { AdminStore } from "@ticketya/shared";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ErrorState, Field } from "./common";
import { useStores } from "./queries";

/** As the API names it in lists, totals and files: a deactivated store may share its name with an active one. */
export const storeLabel = (store: AdminStore) => (store.active ? store.name : `${store.name} (desactivada)`);

/**
 * Stores to filter by, deactivated ones included because their history stays.
 * Empty for a business with one store, which sees no store filter, column or totals.
 */
export function useStoreOptions(): AdminStore[] {
  const stores = useStores().data?.stores ?? [];
  return stores.length > 1 ? stores : [];
}

/** Without the list of stores a business with several would look like it has one. */
export function StoresError() {
  const stores = useStores();
  if (!stores.isError || stores.data) return null;
  return (
    <div className="mb-4">
      <ErrorState error={stores.error} onRetry={() => stores.refetch()} />
    </div>
  );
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
            {storeLabel(store)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  );
}
