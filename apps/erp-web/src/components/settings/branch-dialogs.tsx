"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BranchResponse } from "@ticketya/erp-api/schemas/branches";
import {
  type DocumentType,
  documentTypeSchema,
  SERIES_PREFIX,
  type SeriesResponse,
} from "@ticketya/erp-api/schemas/document-series";
import type { StoresResponse } from "@ticketya/erp-api/schemas/stores";
import type { WarehouseResponse } from "@ticketya/erp-api/schemas/warehouses";
import { useState } from "react";
import { Field, FormDialog, TextField } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { NativeSelect } from "@/components/ui/native-select";
import { InputError, parseResponse } from "@/lib/api";
import { changesFrom, optionalText, text } from "@/lib/forms";
import { UbigeoField } from "./company-settings";

export type Branch = BranchResponse["branch"];
export type ErpStore = StoresResponse["stores"][number];
export type Warehouse = WarehouseResponse["warehouse"];
export type Series = SeriesResponse["series"];

export const DOCUMENT_TYPES: Record<DocumentType, string> = {
  factura: "Factura",
  boleta: "Boleta",
  factura_credit_note: "Nota de crédito de factura",
  boleta_credit_note: "Nota de crédito de boleta",
  despatch_guide: "Guía de remisión",
};

/** `required` accepts a text of only spaces. */
const NOT_BLANK = { pattern: ".*\\S.*", title: "Escribe un nombre." };

/** Closes the dialog once the screen shows the change. */
export function useSave(run: (data: FormData) => Promise<unknown>, onClose: () => void) {
  const queryClient = useQueryClient();
  // Nothing saved here changes the stores, and waiting for them would keep the dialog locked.
  const refresh = () => queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== "stores" });
  const { mutate, isPending, error } = useMutation({
    mutationFn: run,
    onSuccess: async () => {
      await refresh();
      onClose();
    },
    // It may be refused for something this screen does not show yet.
    onError: (error) => {
      if (!(error instanceof InputError)) refresh();
    },
  });
  return { onSubmit: (data: FormData) => mutate(data), pending: isPending, error, onClose };
}

/** All of them, closed ones too. */
export function useBranches(enabled: boolean) {
  const { api } = useWorkspace();
  return useQuery({
    enabled,
    queryKey: ["branches", "all"],
    queryFn: async () => (await parseResponse(api.branches.$get({ query: { includeInactive: "true" } }))).branches,
  });
}

export const storeName = ({ name, active }: ErpStore) => (active ? name : `${name} (desactivada)`);

/** The TicketYa stores, only for owners. The screen works without them. */
export function useStores(enabled: boolean) {
  const { api } = useWorkspace();
  return useQuery({
    enabled,
    queryKey: ["stores"],
    queryFn: async () => (await parseResponse(api.stores.$get())).stores,
  });
}

/** Its value is not sent while the stores are unknown, so the link stays as it is. */
function StoreField({ branch, saving }: { branch?: Branch; saving: boolean }) {
  const { data: branches = [] } = useBranches(true);
  const { data: stores, isError } = useStores(true);
  const linked = branch?.storeId ?? "";
  return (
    <Field
      label="Tienda de TicketYa"
      htmlFor="storeId"
      hint={
        stores
          ? "Las ventas de sus cajas entran a esta sucursal."
          : isError
            ? "No pudimos leer tus tiendas de TicketYa. Puedes guardar lo demás y enlazarla después."
            : "Buscando tus tiendas…"
      }
    >
      {stores ? (
        <NativeSelect
          // Not the same element as the empty one below: React would ignore `defaultValue`.
          key="loaded"
          id="storeId"
          name="storeId"
          className="w-full"
          defaultValue={linked}
          disabled={saving}
        >
          <option value="">Sin enlazar</option>
          {linked && !stores.some(({ id }) => id === linked) ? <option value={linked}>Tienda enlazada</option> : null}
          {stores.map((store) => {
            const other = branches.find((row) => row.storeId === store.id && row.id !== branch?.id);
            return (
              <option key={store.id} value={store.id} disabled={other !== undefined}>
                {storeName(store)}
                {other ? ` · enlazada a ${other.name}${other.active ? "" : ", que está desactivada"}` : null}
              </option>
            );
          })}
        </NativeSelect>
      ) : (
        <NativeSelect key="unknown" id="storeId" className="w-full" disabled />
      )}
    </Field>
  );
}

/** Without `branch`, a new one. */
export function BranchDialog({ branch, onClose }: { branch?: Branch; onClose: () => void }) {
  const { api } = useWorkspace();
  const save = useSave(async (data) => {
    const values = {
      name: text(data, "name"),
      establishmentCode: text(data, "establishmentCode"),
      address: optionalText(data, "address"),
      ubigeo: optionalText(data, "ubigeo"),
      phone: optionalText(data, "phone"),
      ...(data.has("storeId") ? { storeId: optionalText(data, "storeId") } : {}),
    };
    if (!branch) return parseResponse(api.branches.$post({ json: values }));
    const json = changesFrom(branch, values);
    return json ? parseResponse(api.branches[":id"].$patch({ param: { id: branch.id }, json })) : null;
  }, onClose);
  return (
    <FormDialog
      title={branch ? "Editar sucursal" : "Agregar sucursal"}
      description={branch ? undefined : "La creamos con su almacén principal y sus series."}
      submitLabel={branch ? "Guardar cambios" : "Agregar sucursal"}
      {...save}
    >
      <TextField name="name" label="Nombre" defaultValue={branch?.name} required {...NOT_BLANK} maxLength={200} />
      <TextField
        name="establishmentCode"
        label="Código de establecimiento"
        hint="Está en tu ficha RUC, en establecimientos anexos. 0000 es tu domicilio fiscal."
        defaultValue={branch?.establishmentCode}
        required
        inputMode="numeric"
        pattern="\s*\d{4}\s*"
        title="El código tiene 4 dígitos."
      />
      <TextField name="address" label="Dirección" defaultValue={branch?.address ?? ""} maxLength={300} />
      <div className="grid gap-4 sm:grid-cols-2">
        <UbigeoField defaultValue={branch?.ubigeo} />
        <TextField name="phone" label="Teléfono" type="tel" defaultValue={branch?.phone ?? ""} maxLength={50} />
      </div>
      <StoreField branch={branch} saving={save.pending} />
    </FormDialog>
  );
}

/** Without `warehouse`, a new one of the branch. */
export function WarehouseDialog({
  branch,
  warehouse,
  onClose,
}: {
  branch: Branch;
  warehouse?: Warehouse;
  onClose: () => void;
}) {
  const { api } = useWorkspace();
  const save = useSave(async (data) => {
    const name = text(data, "name");
    if (!warehouse) return parseResponse(api.warehouses.$post({ json: { branchId: branch.id, name } }));
    if (name === warehouse.name) return null;
    return parseResponse(api.warehouses[":id"].$patch({ param: { id: warehouse.id }, json: { name } }));
  }, onClose);
  return (
    <FormDialog
      title={warehouse ? "Editar almacén" : `Agregar almacén a ${branch.name}`}
      submitLabel={warehouse ? "Guardar cambios" : "Agregar almacén"}
      {...save}
    >
      <TextField name="name" label="Nombre" defaultValue={warehouse?.name} required {...NOT_BLANK} maxLength={200} />
    </FormDialog>
  );
}

/** Not `type="number"`: the wheel of the mouse would change it, and a used series never goes back. */
function NumberField({ hint, ...props }: { hint: string; defaultValue?: number; required?: boolean }) {
  return (
    <TextField
      name="nextNumber"
      label="Próximo número"
      hint={hint}
      inputMode="numeric"
      pattern="\s*0*[1-9]\d{0,7}\s*"
      title="Un número entero, de 1 a 99999999."
      {...props}
    />
  );
}

export function NewSeriesDialog({ branch, onClose }: { branch: Branch; onClose: () => void }) {
  const { api } = useWorkspace();
  const [type, setType] = useState<DocumentType>("factura");
  const letter = SERIES_PREFIX[type];
  const save = useSave(async (data) => {
    const json = {
      branchId: branch.id,
      type,
      series: text(data, "series").toUpperCase(),
      // Always sent: without it, a series that was deleted comes back with its old number.
      nextNumber: Number(text(data, "nextNumber") || 1),
    };
    return parseResponse(api["document-series"].$post({ json }));
  }, onClose);
  return (
    <FormDialog
      title={`Agregar serie a ${branch.name}`}
      description="No repitas una serie que ya usaste en otro sistema: SUNAT rechaza los números repetidos."
      submitLabel="Agregar serie"
      {...save}
    >
      <Field label="Comprobante" htmlFor="type">
        <NativeSelect
          id="type"
          className="w-full"
          value={type}
          disabled={save.pending}
          onChange={(event) => setType(documentTypeSchema.parse(event.target.value))}
        >
          {documentTypeSchema.options.map((option) => (
            <option key={option} value={option}>
              {DOCUMENT_TYPES[option]}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          name="series"
          label="Serie"
          hint={`4 letras o números. Empieza con ${letter}.`}
          required
          className="h-11 uppercase lg:h-9"
          pattern={`\\s*[${letter}${letter.toLowerCase()}][0-9A-Za-z]{3}\\s*`}
          title={`La serie tiene 4 letras o números y empieza con ${letter}.`}
        />
        <NumberField hint="Déjalo vacío para empezar en 1." />
      </div>
    </FormDialog>
  );
}

export function SeriesNumberDialog({ series, onClose }: { series: Series; onClose: () => void }) {
  const { api } = useWorkspace();
  const used = series.lastNumber !== null;
  const save = useSave(async (data) => {
    const nextNumber = Number(text(data, "nextNumber"));
    // Not touched: someone else may have changed it meanwhile.
    if (nextNumber === series.nextNumber) return null;
    if (used && nextNumber < series.nextNumber) {
      throw new InputError(`Ya usaste los números anteriores: escribe ${series.nextNumber} o uno mayor.`);
    }
    return parseResponse(api["document-series"][":id"].$patch({ param: { id: series.id }, json: { nextNumber } }));
  }, onClose);
  return (
    <FormDialog
      title={`Cambiar el número de ${series.series}`}
      description={
        used
          ? "Esta serie ya tiene comprobantes: su número solo puede subir y no podrás regresarlo."
          : "Es el número que tendrá el próximo comprobante de esta serie."
      }
      submitLabel="Guardar número"
      {...save}
    >
      <NumberField hint={used ? `Desde ${series.nextNumber}.` : "Desde 1."} defaultValue={series.nextNumber} required />
    </FormDialog>
  );
}

export interface Confirmation {
  title: string;
  description: string;
  label: string;
  destructive?: boolean;
  run: () => Promise<unknown>;
}

export function ConfirmDialog({
  confirmation: { run, label, ...texts },
  onClose,
}: {
  confirmation: Confirmation;
  onClose: () => void;
}) {
  const save = useSave(run, onClose);
  return <FormDialog submitLabel={label} {...texts} {...save} />;
}
