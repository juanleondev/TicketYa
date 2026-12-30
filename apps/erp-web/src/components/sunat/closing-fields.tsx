import { toLimaDateString } from "@ticketya/shared";
import type { ReactNode } from "react";
import { DateInput } from "@/components/form/date-input";
import { Field, TextField } from "@/components/form/fields";
import type { BackTyped } from "@/lib/close-document";

/** When the goods were back on the shelf: now, unless they say another time. */
export function WhenBack({
  legend = "¿Cuándo volvieron?",
  now = "Ahora",
  before = "Antes",
  help = "Así no se cuentan dos veces si ya hiciste un conteo.",
  back,
  error,
  pending,
  onChange,
}: {
  legend?: string;
  now?: string;
  before?: string;
  help?: string;
  back: BackTyped | null;
  error?: string;
  pending: boolean;
  onChange: (back: BackTyped | null) => void;
}) {
  return (
    <Options legend={legend} error={error} disabled={pending}>
      <Option name="when" label={now} checked={back === null} onChange={() => onChange(null)} />
      <Option
        name="when"
        label={before}
        description={help}
        checked={back !== null}
        onChange={() => onChange({ day: toLimaDateString(new Date()), time: "" })}
      />
      {back ? (
        <div className="flex flex-wrap gap-3">
          <Field label="Día" htmlFor="backDay">
            <DateInput
              id="backDay"
              className="[&>input]:h-11 lg:[&>input]:h-9"
              value={back.day}
              readOnly={pending}
              onChange={(day) => onChange({ ...back, day })}
            />
          </Field>
          <TextField
            name="backTime"
            label="Hora"
            type="time"
            value={back.time}
            onChange={(event) => onChange({ ...back, time: event.target.value })}
          />
        </div>
      ) : null}
    </Options>
  );
}

export function Reason({
  value,
  error,
  pending,
  onChange,
}: {
  value: string;
  error?: string;
  pending: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Field label="Motivo" htmlFor="reason" error={error} hint="Queda en el historial de cambios.">
      <textarea
        id="reason"
        name="reason"
        rows={2}
        maxLength={500}
        className="w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        aria-invalid={Boolean(error)}
        aria-describedby={error ? "reason-error" : undefined}
        value={value}
        readOnly={pending}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

export function Options({
  legend,
  error,
  disabled,
  children,
}: {
  legend: string;
  error?: string;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <fieldset disabled={disabled} className="grid gap-1">
      <legend className="mb-1 font-medium text-sm">{legend}</legend>
      {children}
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

export function Option({
  type = "radio",
  name,
  label,
  description,
  checked,
  onChange,
}: {
  type?: "radio" | "checkbox";
  name: string;
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-2.5 py-1.5 text-sm lg:min-h-9">
      <input
        type={type}
        name={name}
        className="mt-0.5 size-4 shrink-0 accent-primary"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        {label}
        {description ? <span className="block text-muted-foreground">{description}</span> : null}
      </span>
    </label>
  );
}
