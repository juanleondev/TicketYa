"use client";

import type { UseQueryResult } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { AmountInput } from "@/components/form/amount-input";
import { DateInput } from "@/components/form/date-input";
import { Field, Section } from "@/components/form/fields";
import { Choice } from "@/components/sales/choice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { apiErrorMessage } from "@/lib/api";
import { driverName } from "@/lib/despatch-guides";
import { type CarriageDraft, type Errors, TRANSPORT_KINDS } from "@/lib/guide-form";
import type { useTransport } from "./queries";
import { CarrierDialog, DriverDialog, VehicleDialog } from "./transport-dialogs";

const CONTROL = "h-11 w-full lg:h-9";

/** When and how the goods travel, and what they weigh. The same for every guide. */
export function CarriageFields({
  draft,
  errors,
  transport: { drivers, vehicles, carriers },
  onChange,
}: {
  draft: CarriageDraft;
  /** Empty until they try to issue it. */
  errors: Errors;
  transport: ReturnType<typeof useTransport>;
  onChange: (changes: Partial<CarriageDraft>) => void;
}) {
  const [adding, setAdding] = useState<"driver" | "vehicle" | "carrier" | null>(null);
  const close = () => setAdding(null);
  const control = (name: string) => ({
    id: name,
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? `${name}-error` : undefined,
  });
  const field = (name: string, label: string, hint?: string) => ({ label, htmlFor: name, hint, error: errors[name] });
  return (
    <Section title="Traslado">
      <div className="grid gap-4">
        <Choice
          legend="¿Quién lo lleva?"
          name="transport-kind"
          options={TRANSPORT_KINDS}
          value={draft.kind}
          onChange={(kind) => onChange({ kind })}
        />
        {draft.kind === "private" ? (
          <div className="grid gap-4 md:grid-cols-2">
            <SavedSelect
              {...field("driver", "Chofer")}
              query={drivers}
              nameOf={(driver) => `${driverName(driver)} · ${driver.idNumber}`}
              value={draft.driver}
              onChange={(driver) => onChange({ driver })}
              onAdd={() => setAdding("driver")}
              addLabel="Agregar chofer"
            />
            <SavedSelect
              {...field("vehicle", "Vehículo")}
              query={vehicles}
              nameOf={({ plate, description }) => [plate, description].filter(Boolean).join(" · ")}
              value={draft.vehicle}
              onChange={(vehicle) => onChange({ vehicle })}
              onAdd={() => setAdding("vehicle")}
              addLabel="Agregar vehículo"
            />
          </div>
        ) : draft.kind === "public" ? (
          <SavedSelect
            {...field("carrier", "Transportista")}
            query={carriers}
            nameOf={({ name, ruc }) => `${name} · RUC ${ruc}`}
            value={draft.carrier}
            onChange={(carrier) => onChange({ carrier })}
            onAdd={() => setAdding("carrier")}
            addLabel="Agregar transportista"
          />
        ) : (
          <p className="text-muted-foreground text-sm">SUNAT no pide el chofer ni la placa.</p>
        )}
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
          <Field
            {...field(
              "transportDate",
              draft.kind === "public" ? "Fecha de entrega al transportista" : "Fecha de salida",
            )}
          >
            <DateInput
              {...control("transportDate")}
              className="w-full [&>input:first-child]:h-11 lg:[&>input:first-child]:h-9"
              value={draft.transportDate}
              onChange={(transportDate) => onChange({ transportDate })}
            />
          </Field>
          <Field {...field("weight", "Peso total en kilos", "Con el embalaje.")}>
            <AmountInput
              {...control("weight")}
              kind="quantity"
              className="h-11 lg:h-9"
              value={draft.weight}
              onChange={(weight) => onChange({ weight })}
            />
          </Field>
          <Field {...field("packages", "Bultos")}>
            <Input
              {...control("packages")}
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              className="h-11 text-right tabular-nums lg:h-9"
              value={draft.packages}
              onChange={(event) => onChange({ packages: event.target.value })}
            />
          </Field>
        </div>
        <Field label="Nota (opcional)" htmlFor="note" hint="Sale impresa en la guía.">
          <Input
            id="note"
            autoComplete="off"
            maxLength={250}
            className="h-11 lg:h-9"
            value={draft.note}
            onChange={(event) => onChange({ note: event.target.value })}
          />
        </Field>
      </div>
      {adding === "driver" ? <DriverDialog onClose={close} onSaved={({ id }) => onChange({ driver: id })} /> : null}
      {adding === "vehicle" ? <VehicleDialog onClose={close} onSaved={({ id }) => onChange({ vehicle: id })} /> : null}
      {adding === "carrier" ? <CarrierDialog onClose={close} onSaved={({ id }) => onChange({ carrier: id })} /> : null}
    </Section>
  );
}

function SavedSelect<Item extends { id: string }>({
  label,
  htmlFor,
  error,
  query,
  nameOf,
  value,
  onChange,
  onAdd,
  addLabel,
}: {
  label: string;
  htmlFor: string;
  error?: string;
  query: UseQueryResult<Item[]>;
  nameOf: (item: Item) => string;
  value: string;
  onChange: (id: string) => void;
  onAdd: () => void;
  addLabel: string;
}): ReactNode {
  const items = query.data ?? [];
  // One that was deleted meanwhile is nobody.
  const chosen = items.some(({ id }) => id === value) ? value : "";
  return (
    <div className="grid content-start gap-1.5">
      <Field label={label} htmlFor={htmlFor} error={error}>
        <div className="flex gap-2">
          <div className="min-w-0 flex-1">
            <NativeSelect
              id={htmlFor}
              className={CONTROL}
              value={chosen}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${htmlFor}-error` : undefined}
              onChange={(event) => onChange(event.target.value)}
            >
              <NativeSelectOption value="">
                {query.isPending ? "Cargando…" : items.length === 0 ? "Todavía no hay" : "Elige uno"}
              </NativeSelectOption>
              {items.map((item) => (
                <NativeSelectOption key={item.id} value={item.id}>
                  {nameOf(item)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <Button variant="outline" size="lg" className="h-11 lg:h-9" aria-label={addLabel} onClick={onAdd}>
            <PlusIcon /> Agregar
          </Button>
        </div>
      </Field>
      {query.isError ? (
        <p role="alert" className="text-destructive text-sm">
          {apiErrorMessage(query.error)}{" "}
          <button type="button" className="font-medium underline" onClick={() => query.refetch()}>
            Reintentar
          </button>
        </p>
      ) : null}
    </div>
  );
}
