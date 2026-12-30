"use client";

import { type AmountKind, type Currency, formatAmount, parseAmount } from "@/lib/amounts";
import { cn } from "@/lib/utils";
import { ParsedInput, type ParsedInputProps } from "./parsed-input";

/** Money, a unit price or a quantity, as the exact text of the API. Shown with thousands: `1,500.50`. */
export function AmountInput({
  kind = "amount",
  currency = "PEN",
  className,
  ...props
}: ParsedInputProps & { kind?: AmountKind; currency?: Currency }) {
  return (
    <ParsedInput
      inputMode="decimal"
      {...props}
      className={cn("text-right tabular-nums", className)}
      parse={(text) => parseAmount(text, kind, currency)}
      format={(value) => formatAmount(value, kind, currency)}
    />
  );
}
