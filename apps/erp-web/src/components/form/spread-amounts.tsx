"use client";

import { errorProps } from "@/components/collections/money-fields";
import { AmountInput } from "@/components/form/amount-input";
import type { Currency } from "@/lib/amounts";

/** How much of a payment goes to each debt. */
export function SpreadAmounts({
  legend,
  order,
  rows,
  currency,
  amounts,
  errors,
  readOnly,
  onChange,
}: {
  legend: string;
  /** Which one is paid first. */
  order: string;
  rows: readonly { id: string; name: string; detail: string }[];
  currency: Currency;
  /** By debt, as typed. */
  amounts: Readonly<Record<string, string>>;
  errors: Readonly<Record<string, string>>;
  readOnly: boolean;
  onChange: (amounts: Readonly<Record<string, string>>) => void;
}) {
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1 font-medium text-sm">{legend}</legend>
      <p className="text-muted-foreground text-xs">{order} Puedes cambiarlo.</p>
      <ul className="grid divide-y rounded-lg border">
        {rows.map(({ id, name, detail }) => {
          const error = errors[id];
          return (
            <li key={id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2">
              <label htmlFor={id} className="text-sm">
                <span className="block font-medium">{name}</span>
                <span className="block text-muted-foreground text-xs tabular-nums">{detail}</span>
              </label>
              <AmountInput
                {...errorProps(id, error)}
                className="h-11 w-32 lg:h-9"
                currency={currency}
                value={amounts[id] ?? ""}
                readOnly={readOnly}
                onChange={(amount) => onChange({ ...amounts, [id]: amount })}
              />
              {error ? (
                <p id={`${id}-error`} role="alert" className="w-full text-right text-destructive text-xs">
                  {error}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
