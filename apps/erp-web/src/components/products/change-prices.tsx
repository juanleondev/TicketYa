"use client";

import { useMutation } from "@tanstack/react-query";
import { MAX_PRICE_CHANGES } from "@ticketya/erp-api/schemas/products";
import { type FormEvent, useState } from "react";
import { BackLink, EmptyState, Notice, PageHeader } from "@/components/common";
import { AmountInput } from "@/components/form/amount-input";
import { Field, FormError, SaveButton, Section, SelectField, TextField } from "@/components/form/fields";
import { moveWithKeys } from "@/components/form/form-keys";
import { useLeaveGuard } from "@/components/form/leave-guard";
import { ConfirmDialog, newKey } from "@/components/form/save-dialog";
import { type Supplier, SupplierPicker } from "@/components/parties/supplier-picker";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { InputError, parseResponse, provesNotSaved } from "@/lib/api";
import { text } from "@/lib/forms";
import { EXPORT_LIMIT, fetchAllRows, ListExportError } from "@/lib/list";
import { type PriceChange, type PricePreview, parsePriceRule, previewPrices, ROUNDINGS } from "@/lib/price-change";
import { canEditProducts, canSeeCosts, costWarning, formatPrice, PRODUCTS_PATH } from "@/lib/products";
import { NotAllowed } from "./product-form";
import { useBrands, useFamilies, useGroups, useIgvRate } from "./queries";

const count = (many: number) => `${many.toLocaleString("es-PE")} ${many === 1 ? "producto" : "productos"}`;

const tooMany = (many: number) =>
  new InputError(
    `Son ${count(many)} y se cambian hasta ${MAX_PRICE_CHANGES.toLocaleString("es-PE")} a la vez. Elige una familia, una marca o un proveedor.`,
  );

/** Raises or lowers many prices at once. Nothing is saved until the user has seen each new price. */
export function ChangePrices() {
  const { session } = useWorkspace();
  // Another form for each change, empty: pressing again must not raise the same prices twice.
  const [changed, setChanged] = useState({ times: 0, products: 0 });
  return (
    <>
      <BackLink href={PRODUCTS_PATH}>Productos</BackLink>
      <PageHeader
        title="Cambiar precios"
        description="Sube o baja los precios de muchos productos a la vez. Antes de guardar verás cómo queda cada uno."
      />
      {canEditProducts(session) ? (
        <PriceForm
          key={changed.times}
          saved={changed.products}
          onSaved={(products) => setChanged(({ times }) => ({ times: times + 1, products }))}
        />
      ) : (
        <NotAllowed />
      )}
    </>
  );
}

function PriceForm({ saved, onSaved }: { saved: number; onSaved: (products: number) => void }) {
  const { api } = useWorkspace();
  const families = useFamilies();
  const groups = useGroups();
  const brands = useBrands();
  const [familyId, setFamilyId] = useState("");
  const [supplier, setSupplier] = useState<Supplier | null>(null);
  const [percentage, setPercentage] = useState("");
  const [changed, setChanged] = useState(false);
  // Whether the answer of a change was lost. Until it is known, starting again could raise the prices twice.
  const [unsure, setUnsure] = useState(false);
  // Already asked for when the preview arrives.
  const igvRate = useIgvRate();
  const preview = useMutation({
    mutationFn: async (data: FormData) => {
      const rule = parsePriceRule(text(data, "direction"), percentage, text(data, "rounding"));
      const chosen = {
        q: text(data, "q"),
        familyId,
        groupId: text(data, "groupId"),
        brandId: text(data, "brandId"),
        supplierId: supplier?.id ?? "",
      };
      const products = await fetchAllRows(
        async (query) => {
          const page = await parseResponse(api.products.$get({ query }));
          if (page.total > EXPORT_LIMIT) throw tooMany(page.total);
          return { rows: page.products, total: page.total };
        },
        ({ id }) => id,
        Object.fromEntries(Object.entries(chosen).filter(([, value]) => value)),
      ).catch((error) => {
        throw error instanceof ListExportError ? new InputError(error.message) : error;
      });
      const found = previewPrices(products, rule);
      if (found.changes.length > MAX_PRICE_CHANGES) throw tooMany(found.changes.length);
      // The key belongs to what was seen: confirming it again after a lost answer changes nothing.
      return { ...found, found: products.length, options: newKey() };
    },
  });
  // What is on the screen has to be what the form says.
  const outdated = () => {
    setChanged(true);
    preview.reset();
  };
  const guard = useLeaveGuard(Boolean(preview.data?.changes.length));
  const lists = [families, groups, brands].filter((list) => list.isError && !list.data);

  return (
    <div className="grid gap-6">
      <form
        className="grid gap-4"
        onKeyDown={moveWithKeys}
        onChange={outdated}
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (!preview.isPending) preview.mutate(new FormData(event.currentTarget));
        }}
      >
        <fieldset disabled={unsure} className="grid min-w-0 gap-4">
          <Section title="Qué productos" description="Los activos que cumplan todo lo que elijas.">
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              <SelectField
                name="familyId"
                label="Familia"
                empty="Todas"
                options={families.data ?? []}
                value={familyId}
                onChange={(event) => setFamilyId(event.target.value)}
              />
              <SelectField
                // Another family has other groups.
                key={familyId}
                name="groupId"
                label="Grupo"
                empty="Todos"
                hint={familyId ? undefined : "Elige primero la familia."}
                options={(groups.data ?? []).filter((group) => group.familyId === familyId)}
              />
              <SelectField name="brandId" label="Marca" empty="Todas" options={brands.data ?? []} />
              <Field label="Proveedor habitual" htmlFor="supplier">
                <SupplierPicker
                  id="supplier"
                  value={supplier}
                  onChange={(next) => {
                    setSupplier(next);
                    outdated();
                  }}
                />
              </Field>
              <TextField name="q" label="Código o descripción" maxLength={100} />
            </div>
            {lists.length > 0 ? (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <FormError error={lists[0]?.error} />
                <Button type="button" variant="outline" onClick={() => lists.map((list) => list.refetch())}>
                  Reintentar
                </Button>
              </div>
            ) : null}
          </Section>
          <Section title="Qué cambio" description="Cambia el precio de lista y, en la misma proporción, el mínimo.">
            <div className="grid gap-4 md:grid-cols-3">
              <SelectField
                name="direction"
                label="Cambio"
                required
                defaultValue="up"
                options={[
                  { id: "up", name: "Subir" },
                  { id: "down", name: "Bajar" },
                ]}
              />
              <Field label="Porcentaje (%)" htmlFor="percentage">
                <AmountInput
                  id="percentage"
                  required
                  placeholder="0.00"
                  className="h-11 lg:h-9"
                  value={percentage}
                  onChange={setPercentage}
                />
              </Field>
              <SelectField name="rounding" label="Redondeo" required defaultValue="0.01" options={ROUNDINGS} />
            </div>
          </Section>
          <FormError error={preview.error} />
          <div className="flex flex-wrap items-center justify-end gap-3">
            {saved > 0 && !changed && preview.isIdle ? (
              <p role="status" className="text-sm text-success">
                Listo: cambiaste los precios de {count(saved)}.
              </p>
            ) : null}
            <SaveButton pending={preview.isPending}>Ver los precios nuevos</SaveButton>
          </div>
        </fieldset>
      </form>
      {preview.data ? (
        <Preview preview={preview.data} igvRate={igvRate} unsure={unsure} setUnsure={setUnsure} onSaved={onSaved} />
      ) : null}
      {guard.dialog}
    </div>
  );
}

function Preview({
  preview: { changes, unpriced, same, impossible, found, options },
  igvRate,
  unsure,
  setUnsure,
  onSaved,
}: {
  preview: PricePreview & { found: number; options: ReturnType<typeof newKey> };
  igvRate: string | undefined;
  unsure: boolean;
  setUnsure: (unsure: boolean) => void;
  onSaved: (products: number) => void;
}) {
  const { api, session } = useWorkspace();
  const [confirming, setConfirming] = useState(false);
  const rows = changes.map((change) => ({
    ...change,
    warning: costWarning({ ...change.product, ...change.after }, igvRate),
  }));
  const below = rows.filter(({ warning }) => warning);
  const unchecked =
    canSeeCosts(session) &&
    igvRate === undefined &&
    changes.some(({ product }) => product.igvType === "taxed" && product.lastCostPen);
  const left = [
    unpriced.length > 0 && `${count(unpriced.length)} sin precio, porque se acuerda en cada venta`,
    same.length > 0 && `${count(same.length)} que con ese redondeo ${same.length === 1 ? "queda" : "quedan"} igual`,
    impossible.length > 0 &&
      `${count(impossible.length)} cuyo precio quedaría en 0 o demasiado alto (${impossible
        .slice(0, 3)
        .map(({ name }) => name)
        .join(", ")}${impossible.length > 3 ? "…" : ""})`,
  ].filter((reason) => reason !== false);

  if (found === 0) {
    return <EmptyState title="Ningún producto cumple lo que elegiste" description="Quita alguna condición." />;
  }
  return (
    <section aria-label="Precios nuevos" className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="status">
          <h2 className="font-semibold text-lg">
            {changes.length === 0 ? "Ningún precio cambia" : `Precios nuevos de ${count(changes.length)}`}
          </h2>
        </div>
        {changes.length > 0 ? (
          <Button size="lg" className="h-11 lg:h-9" onClick={() => setConfirming(true)}>
            Cambiar los precios
          </Button>
        ) : null}
      </div>
      {unsure ? (
        <Notice title="No sabemos si los precios se guardaron">
          Se perdió la respuesta. Cámbialos de nuevo desde aquí: si ya se guardaron, no cambiarán otra vez.
        </Notice>
      ) : null}
      {unchecked ? (
        <Notice title="No pudimos comparar los precios con el costo">
          Falta la tasa del IGV. Puedes cambiarlos, pero no te avisaremos si alguno queda bajo el costo.
        </Notice>
      ) : null}
      {below.length > 0 ? (
        <Notice title="Precios bajo el costo">
          {count(below.length)} no {below.length === 1 ? "cubriría" : "cubrirían"} su último costo.{" "}
          {below.length === 1 ? "Va" : "Van"} primero en la lista.
        </Notice>
      ) : null}
      {left.length > 0 ? <p className="text-muted-foreground text-sm">No cambian: {left.join("; ")}.</p> : null}
      {rows.length > 0 ? <PriceTable rows={[...below, ...rows.filter(({ warning }) => !warning)]} /> : null}
      {confirming ? (
        <ConfirmDialog
          confirmation={{
            title: `¿Cambiar los precios de ${count(changes.length)}?`,
            description:
              "Las cajas también los recibirán. Queda en el historial de cada producto, con el precio anterior.",
            label: "Cambiar precios",
            run: async () => {
              const products = changes.map(({ id, before, after }) => ({ id, before, after }));
              let notSaved = false;
              try {
                const response = await api.products.prices.$post({ json: { products } }, options);
                notSaved = provesNotSaved(response, unsure);
                onSaved((await parseResponse(response)).updated);
              } catch (error) {
                setUnsure(!notSaved);
                throw error;
              }
            },
          }}
          onClose={() => setConfirming(false)}
        />
      ) : null}
    </section>
  );
}

function PriceTable({ rows }: { rows: (PriceChange & { warning: string | null })[] }) {
  return (
    <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="px-3">Código</TableHead>
            <TableHead className="px-3">Descripción</TableHead>
            <TableHead className="px-3 text-right">Precio de lista con IGV</TableHead>
            <TableHead className="px-3 text-right">Precio mínimo con IGV</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ id, product, before, after, warning }) => (
            <TableRow key={id}>
              <TableCell className="px-3 tabular-nums">{product.sku ?? product.code}</TableCell>
              <TableCell className="w-full min-w-56 max-w-0 px-3">
                <span className="block truncate font-medium">{product.name}</span>
                {warning ? <span className="block whitespace-normal text-warning text-xs">{warning}</span> : null}
              </TableCell>
              <PriceCell before={before.listPrice} after={after.listPrice} />
              <PriceCell before={before.minPrice} after={after.minPrice} />
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function PriceCell({ before, after }: { before: string | null; after: string | null }) {
  return (
    <TableCell className="px-3 text-right tabular-nums">
      {after === null ? (
        <span className="text-muted-foreground">—</span>
      ) : after === before ? (
        formatPrice(after)
      ) : (
        <>
          <span className="text-muted-foreground">
            <span className="sr-only">Antes </span>
            {formatPrice(before)}
            <span aria-hidden> → </span>
          </span>
          <span className="sr-only">, ahora </span>
          <span className="font-medium">{formatPrice(after)}</span>
        </>
      )}
    </TableCell>
  );
}
