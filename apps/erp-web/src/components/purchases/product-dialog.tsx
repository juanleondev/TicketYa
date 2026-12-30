"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Product } from "@ticketya/erp-api/schemas/products";
import { useState } from "react";
import { ErrorState } from "@/components/common";
import { Field, FormDialog, TextField } from "@/components/form/fields";
import { useProductCache, useUnits } from "@/components/products/queries";
import { useWorkspace } from "@/components/shell/workspace";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { apiErrorStatus, InputError, parseResponse } from "@/lib/api";
import { optionalText, text } from "@/lib/forms";
import { IGV_TYPES } from "@/lib/products";

/** Registers a product with what a purchase needs. The rest is completed later, in its page. */
export function ProductDialog({
  name,
  onDone,
  onClose,
}: {
  name: string;
  onDone: (product: Product) => void;
  onClose: () => void;
}) {
  const { api } = useWorkspace();
  const units = useUnits();
  const client = useQueryClient();
  const cache = useProductCache();
  // The same for every attempt. With a new one after a lost answer, correcting the name would register a second one.
  const [key] = useState(() => crypto.randomUUID());
  const save = useMutation({
    mutationFn: async (data: FormData) => {
      const json = {
        name: text(data, "name"),
        unitId: text(data, "unitId"),
        sku: optionalText(data, "sku"),
        igvType: text(data, "igvType") as Product["igvType"],
      };
      if (!json.name) throw new InputError("Escribe la descripción.");
      if (!json.unitId) throw new InputError("Elige la unidad.");
      try {
        return (await parseResponse(api.products.$post({ json }, { headers: { "Idempotency-Key": key } }))).product;
      } catch (error) {
        // An earlier attempt was saved, its answer was lost, and the fields changed since.
        if (apiErrorStatus(error) !== 422) throw error;
        throw new InputError("El producto ya se registró con lo que escribiste antes. Ciérralo y búscalo.");
      }
    },
    onSuccess: (product) => cache.saved(product),
    // It may have been saved, with only the answer lost.
    onError: () => {
      cache.reload();
      // The search behind says that there is none.
      client.invalidateQueries({ queryKey: ["search"] });
    },
  });
  return (
    <FormDialog
      title="Nuevo producto"
      description="Lo necesario para la compra. Su precio y lo demás los completas después."
      pending={save.isPending}
      error={save.error}
      onClose={onClose}
      onSubmit={(data) => save.mutate(data, { onSuccess: onDone })}
      submitLabel="Registrar producto"
    >
      {units.isError ? <ErrorState error={units.error} onRetry={units.refetch} /> : null}
      <TextField name="name" label="Descripción" defaultValue={name} required maxLength={300} />
      <TextField name="sku" label="Código comercial" hint="Opcional." maxLength={64} />
      <div className="grid grid-cols-2 gap-4">
        <Field label="Unidad" htmlFor="unitId">
          <NativeSelect id="unitId" name="unitId" required className="h-11 w-full lg:h-9">
            <NativeSelectOption value="">Elige una</NativeSelectOption>
            {units.data?.map(({ id, name }) => (
              <NativeSelectOption key={id} value={id}>
                {name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field label="IGV" htmlFor="igvType">
          <NativeSelect id="igvType" name="igvType" className="h-11 w-full lg:h-9">
            {Object.entries(IGV_TYPES).map(([value, label]) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      </div>
    </FormDialog>
  );
}
