"use client";

import { useMutation } from "@tanstack/react-query";
import type { Product } from "@ticketya/erp-api/schemas/products";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ComponentProps, type FormEvent, useState } from "react";
import { BackLink, EmptyState, ErrorState, PageHeader } from "@/components/common";
import { Field, FormError, SaveButton, Section, TextField } from "@/components/form/fields";
import { type Supplier, SupplierPicker } from "@/components/parties/supplier-picker";
import { useWorkspace } from "@/components/shell/workspace";
import { buttonVariants } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { apiErrorStatus, InputError, parseResponse } from "@/lib/api";
import { changesFrom } from "@/lib/forms";
import {
  canEditProducts,
  costWarning,
  IGV_TYPES,
  PRODUCTS_PATH,
  parsePrice,
  readValues,
  toValues,
} from "@/lib/products";
import { cn } from "@/lib/utils";
import { LoadingProduct, ProductLoader } from "./product-loader";
import { useBrands, useFamilies, useGroups, useIgvRate, useProductCache, useUnits } from "./queries";

/** A new product, empty or starting with the data of another one. */
export function NewProduct({ from }: { from?: string }) {
  const { company, session } = useWorkspace();
  return (
    <>
      <BackLink href={PRODUCTS_PATH}>Productos</BackLink>
      <PageHeader
        title="Nuevo producto"
        description={
          from
            ? "Copiamos los datos del otro producto, menos sus códigos: escribe los de este."
            : "Registra lo que compras o vendes."
        }
      />
      {!canEditProducts(session) ? (
        <NotAllowed />
      ) : !company ? (
        <EmptyState title="Primero registra los datos de tu empresa" description="Están en Configuración, Empresa." />
      ) : from ? (
        <ProductLoader id={from}>{(product) => <ProductForm key={product.id} copied={product} />}</ProductLoader>
      ) : (
        <ProductForm />
      )}
    </>
  );
}

export function EditProduct({ id }: { id: string }) {
  const { session } = useWorkspace();
  return (
    <>
      <BackLink href={`${PRODUCTS_PATH}/${id}`}>Volver al producto</BackLink>
      <PageHeader title="Editar producto" />
      {canEditProducts(session) ? (
        <ProductLoader id={id}>
          {(product) =>
            product.deletedAt ? (
              <EmptyState title="Este producto está eliminado" description="Ya no se puede cambiar." />
            ) : (
              <ProductForm key={product.id} editing={product} />
            )
          }
        </ProductLoader>
      ) : (
        <NotAllowed />
      )}
    </>
  );
}

const NotAllowed = () => (
  <EmptyState title="No puedes cambiar productos" description="Pídeselo al dueño o a alguien de almacén." />
);

/** Waits for the lists, so that no field starts with an option that is not there yet. */
function ProductForm(props: { editing?: Product; copied?: Product }) {
  const lists = { families: useFamilies(), groups: useGroups(), brands: useBrands(), units: useUnits() };
  const { families, groups, brands, units } = lists;
  if (families.data && groups.data && brands.data && units.data) {
    return (
      <ProductFields {...props} families={families.data} groups={groups.data} brands={brands.data} units={units.data} />
    );
  }
  const failed = Object.values(lists).filter((list) => list.isError);
  if (failed[0]) return <ErrorState error={failed[0].error} onRetry={() => failed.map((list) => list.refetch())} />;
  return <LoadingProduct />;
}

interface Named {
  id: string;
  name: string;
}

function ProductFields({
  editing,
  copied,
  families,
  groups,
  brands,
  units,
}: {
  editing?: Product;
  copied?: Product;
  families: Named[];
  groups: (Named & { familyId: string })[];
  brands: Named[];
  units: Named[];
}) {
  const { api } = useWorkspace();
  const router = useRouter();
  const cache = useProductCache();
  const igvRate = useIgvRate();
  // What the fields started with. Someone else may save the product meanwhile.
  const [opened] = useState(editing);
  const [start] = useState(() => {
    const source = editing ?? copied;
    const values = source && toValues(source);
    return editing || !values ? values : { ...values, sku: null, previousCode: null, barcode: null };
  });
  const [familyId, setFamilyId] = useState(start?.familyId ?? "");
  const [groupId, setGroupId] = useState(start?.groupId ?? "");
  const [supplier, setSupplier] = useState<Supplier | null>((editing ?? copied)?.supplier ?? null);
  const [price, setPrice] = useState({
    igvType: start?.igvType ?? "taxed",
    listPrice: start?.listPrice ?? "",
    minPrice: start?.minPrice ?? "",
  });
  // The same for every attempt, so that saving again after a lost answer does not add it twice.
  const [key] = useState(() => crypto.randomUUID());

  const save = useMutation({
    mutationFn: async (data: FormData) => {
      const values = readValues(data, supplier?.id ?? null);
      if (opened) {
        const json = changesFrom(toValues(opened), values);
        const param = { id: opened.id };
        return parseResponse(json ? api.products[":id"].$patch({ param, json }) : api.products[":id"].$get({ param }));
      }
      try {
        return await parseResponse(api.products.$post({ json: values }, { headers: { "Idempotency-Key": key } }));
      } catch (error) {
        // An earlier attempt was saved, its answer was lost, and the fields changed since.
        if (apiErrorStatus(error) !== 422) throw error;
        throw new InputError("El producto ya se registró con lo que escribiste antes. Búscalo en la lista y edítalo.");
      }
    },
    onSuccess: ({ product }) => cache.saved(product),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending || save.isSuccess) return;
    save.mutate(new FormData(event.currentTarget), {
      onSuccess: ({ product }) => router.replace(`${PRODUCTS_PATH}/${product.id}`),
    });
  }

  const warning = opened && costWarning({ ...opened, ...readPrices(price) }, igvRate);
  const priceInput = { inputMode: "decimal", placeholder: "0.00", className: "h-11 tabular-nums lg:h-9" } as const;
  return (
    <form className="grid gap-4" onSubmit={submit}>
      <Section title="Datos">
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          <div className="md:col-span-2 lg:col-span-3">
            <TextField
              name="name"
              label="Descripción"
              hint="Así sale en tus comprobantes."
              defaultValue={start?.name}
              required
              maxLength={300}
              autoFocus={!editing}
            />
          </div>
          <TextField name="sku" label="Código comercial" defaultValue={start?.sku ?? ""} maxLength={64} />
          <TextField
            name="previousCode"
            label="Código anterior"
            hint="También se encuentra por este."
            defaultValue={start?.previousCode ?? ""}
            maxLength={64}
          />
          <TextField
            name="barcode"
            label="Código de barras"
            defaultValue={start?.barcode ?? ""}
            maxLength={64}
            // A scanner ends with Enter, which would save the form half filled in.
            onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
          />
          <SelectField name="unitId" label="Unidad" options={units} defaultValue={start?.unitId ?? ""} required />
          <TextField
            name="sunatCode"
            label="Código de producto SUNAT"
            hint="Opcional, 8 dígitos."
            defaultValue={start?.sunatCode ?? ""}
            inputMode="numeric"
            pattern="\s*\d{8}\s*"
            title="El código de producto SUNAT tiene 8 dígitos."
          />
        </div>
      </Section>
      <Section title="Clasificación">
        <div className="grid gap-4 md:grid-cols-2">
          <SelectField
            name="familyId"
            label="Familia"
            options={families}
            value={familyId}
            onChange={(event) => {
              setFamilyId(event.target.value);
              setGroupId("");
            }}
          />
          <SelectField
            name="groupId"
            label="Grupo"
            hint={familyId ? undefined : "Elige primero la familia."}
            options={groups.filter((group) => group.familyId === familyId)}
            value={groupId}
            onChange={(event) => setGroupId(event.target.value)}
          />
          <SelectField name="brandId" label="Marca" options={brands} defaultValue={start?.brandId ?? ""} />
          <Field label="Proveedor habitual" htmlFor="supplier">
            <SupplierPicker id="supplier" value={supplier} onChange={setSupplier} />
          </Field>
        </div>
      </Section>
      <Section title="Precio" description="En soles y con IGV. Déjalo vacío si lo acuerdas en cada venta.">
        <div className="grid gap-4 md:grid-cols-3">
          <TextField
            {...priceInput}
            name="listPrice"
            label="Precio de lista (S/)"
            value={price.listPrice}
            onChange={({ target }) => setPrice((before) => ({ ...before, listPrice: target.value }))}
          />
          <TextField
            {...priceInput}
            name="minPrice"
            label="Precio mínimo (S/)"
            value={price.minPrice}
            onChange={({ target }) => setPrice((before) => ({ ...before, minPrice: target.value }))}
          />
          <Field label="IGV" htmlFor="igvType">
            <NativeSelect
              id="igvType"
              name="igvType"
              className="w-full [&>select]:h-11 lg:[&>select]:h-9"
              value={price.igvType}
              onChange={({ target }) =>
                setPrice((before) => ({ ...before, igvType: target.value as Product["igvType"] }))
              }
            >
              {Object.entries(IGV_TYPES).map(([value, label]) => (
                <NativeSelectOption key={value} value={value}>
                  {label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        </div>
        <p role="status" className="mt-3 text-sm text-warning empty:hidden">
          {warning}
        </p>
      </Section>
      <FormError error={save.error} />
      <div className="flex flex-wrap items-center gap-3">
        <SaveButton pending={save.isPending || save.isSuccess}>
          {editing ? "Guardar cambios" : "Registrar producto"}
        </SaveButton>
        <Link
          href={editing ? `${PRODUCTS_PATH}/${editing.id}` : PRODUCTS_PATH}
          className={cn(buttonVariants({ variant: "outline", size: "lg", className: "h-11 lg:h-9" }))}
        >
          Cancelar
        </Link>
      </div>
    </form>
  );
}

/** For the warning, while they are typed: what cannot be read yet is left out. */
function readPrices({ igvType, ...typed }: Pick<Product, "igvType"> & { listPrice: string; minPrice: string }) {
  const read = (text: string) => {
    try {
      return parsePrice(text);
    } catch {
      return null;
    }
  };
  return { igvType, listPrice: read(typed.listPrice), minPrice: read(typed.minPrice) };
}

function SelectField({
  name,
  label,
  hint,
  options,
  ...props
}: { name: string; label: string; hint?: string; options: readonly Named[] } & Omit<ComponentProps<"select">, "size">) {
  return (
    <Field label={label} htmlFor={name} hint={hint}>
      <NativeSelect id={name} name={name} className="w-full [&>select]:h-11 lg:[&>select]:h-9" {...props}>
        <NativeSelectOption value="">{props.required ? "Elige una" : "Sin elegir"}</NativeSelectOption>
        {options.map((option) => (
          <NativeSelectOption key={option.id} value={option.id}>
            {option.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  );
}
