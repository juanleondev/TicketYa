"use client";

import type { CarrierResponse, DriverResponse, VehicleResponse } from "@ticketya/erp-api/schemas/transport";
import { useState } from "react";
import { Field, FormDialog, TextField } from "@/components/form/fields";
import { NOT_BLANK, useSaveRow } from "@/components/form/save-dialog";
import { useWorkspace } from "@/components/shell/workspace";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { parseResponse } from "@/lib/api";
import { codePattern, NOT_ZEROS, withDocument } from "@/lib/despatch-guides";
import { changesFrom, optionalText, text } from "@/lib/forms";
import { DOC_TYPES } from "@/lib/parties";

export type SavedDriver = DriverResponse["driver"];
export type SavedVehicle = VehicleResponse["vehicle"];
export type SavedCarrier = CarrierResponse["carrier"];

interface DialogProps<Row> {
  /** Without it, a new one. */
  row?: Row;
  onClose: () => void;
  /** With the one that was added or changed, before closing. */
  onSaved?: (row: Row) => void;
}

const ID_TYPES = ["dni", "ce", "passport"] as const;
type IdType = (typeof ID_TYPES)[number];

export function DriverDialog({ row, onClose, onSaved }: DialogProps<SavedDriver>) {
  const { api } = useWorkspace();
  const [idType, setIdType] = useState<IdType>(row?.idType ?? "dni");
  const dni = idType === "dni";
  const state = useSaveRow(async (data, { options, unsure }) => {
    const values = {
      idType,
      idNumber: text(data, "idNumber"),
      firstNames: text(data, "firstNames"),
      lastNames: text(data, "lastNames"),
      licence: text(data, "licence"),
    };
    if (!row) {
      const { driver } = await parseResponse(api.drivers.$post({ json: values }, options));
      return onSaved?.(driver);
    }
    const changes = unsure ? values : changesFrom<typeof values>(row, values);
    if (!changes) return;
    const json = withDocument(changes, values);
    const { driver } = await parseResponse(api.drivers[":id"].$patch({ param: { id: row.id }, json }));
    onSaved?.(driver);
  }, onClose);
  return (
    <FormDialog
      title={row ? "Editar chofer" : "Agregar chofer"}
      submitLabel={row ? "Guardar cambios" : "Agregar chofer"}
      {...state}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Documento" htmlFor="idType">
          <NativeSelect
            id="idType"
            className="h-11 w-full lg:h-9"
            value={idType}
            disabled={state.pending}
            onChange={(event) => setIdType(event.target.value as IdType)}
          >
            {ID_TYPES.map((type) => (
              <NativeSelectOption key={type} value={type}>
                {DOC_TYPES[type]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <TextField
          name="idNumber"
          label="Número"
          inputMode={dni ? "numeric" : undefined}
          defaultValue={row?.idNumber}
          required
          pattern={dni ? codePattern("8", "0-9") : codePattern("4,12")}
          title={dni ? "El DNI tiene 8 dígitos." : "Tiene de 4 a 12 letras o números."}
          maxLength={40}
        />
        <TextField
          name="firstNames"
          label="Nombres"
          defaultValue={row?.firstNames}
          required
          {...NOT_BLANK}
          maxLength={250}
        />
        <TextField
          name="lastNames"
          label="Apellidos"
          defaultValue={row?.lastNames}
          required
          {...NOT_BLANK}
          title="Escribe los apellidos."
          maxLength={250}
        />
      </div>
      <TextField
        name="licence"
        label="Licencia de conducir"
        hint="Como sale en el brevete: 9 o 10 letras y números."
        defaultValue={row?.licence}
        required
        pattern={NOT_ZEROS + codePattern("9,10")}
        title="La licencia tiene 9 o 10 letras y números."
        maxLength={40}
      />
    </FormDialog>
  );
}

export function VehicleDialog({ row, onClose, onSaved }: DialogProps<SavedVehicle>) {
  const { api } = useWorkspace();
  const state = useSaveRow(async (data, { options, unsure }) => {
    const values = { plate: text(data, "plate"), description: optionalText(data, "description") };
    if (!row) {
      const { vehicle } = await parseResponse(api.vehicles.$post({ json: values }, options));
      return onSaved?.(vehicle);
    }
    const json = unsure ? values : changesFrom<typeof values>(row, values);
    if (!json) return;
    const { vehicle } = await parseResponse(api.vehicles[":id"].$patch({ param: { id: row.id }, json }));
    onSaved?.(vehicle);
  }, onClose);
  return (
    <FormDialog
      title={row ? "Editar vehículo" : "Agregar vehículo"}
      submitLabel={row ? "Guardar cambios" : "Agregar vehículo"}
      {...state}
    >
      <TextField
        name="plate"
        label="Placa"
        defaultValue={row?.plate}
        required
        pattern={NOT_ZEROS + codePattern("6,8")}
        title="La placa tiene de 6 a 8 letras y números."
        maxLength={40}
      />
      <TextField
        name="description"
        label="Descripción"
        hint="Opcional, para reconocerlo: «Camión blanco»."
        defaultValue={row?.description ?? ""}
        maxLength={100}
      />
    </FormDialog>
  );
}

export function CarrierDialog({ row, onClose, onSaved }: DialogProps<SavedCarrier>) {
  const { api } = useWorkspace();
  const state = useSaveRow(async (data, { options, unsure }) => {
    const values = {
      ruc: text(data, "ruc"),
      name: text(data, "name"),
      mtcNumber: optionalText(data, "mtcNumber"),
    };
    if (!row) {
      const { carrier } = await parseResponse(api.carriers.$post({ json: values }, options));
      return onSaved?.(carrier);
    }
    const json = unsure ? values : changesFrom<typeof values>(row, values);
    if (!json) return;
    const { carrier } = await parseResponse(api.carriers[":id"].$patch({ param: { id: row.id }, json }));
    onSaved?.(carrier);
  }, onClose);
  return (
    <FormDialog
      title={row ? "Editar transportista" : "Agregar transportista"}
      submitLabel={row ? "Guardar cambios" : "Agregar transportista"}
      {...state}
    >
      <TextField
        name="ruc"
        label="RUC"
        inputMode="numeric"
        defaultValue={row?.ruc}
        required
        pattern="\s*\d{11}\s*"
        title="El RUC tiene 11 dígitos."
        maxLength={20}
      />
      <TextField
        name="name"
        label="Razón social"
        defaultValue={row?.name}
        required
        {...NOT_BLANK}
        title="Escribe la razón social."
        maxLength={250}
      />
      <TextField
        name="mtcNumber"
        label="Registro del MTC"
        hint="Opcional. Es su número en el Ministerio de Transportes."
        defaultValue={row?.mtcNumber ?? ""}
        pattern={codePattern("1,20")}
        title="Tiene hasta 20 letras y números."
        maxLength={40}
      />
    </FormDialog>
  );
}
