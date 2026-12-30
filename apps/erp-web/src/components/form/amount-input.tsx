"use client";

import { type AmountKind, formatAmount, parseAmount } from "@/lib/amounts";
import { cn } from "@/lib/utils";
import { ParsedInput, type ParsedInputProps } from "./parsed-input";

/** Money, a unit price or a quantity, as the exact text of the API. Shown with thousands: `1,500.50`. */
export function AmountInput({ kind = "amount", className, ...props }: ParsedInputProps & { kind?: AmountKind }) {
  return (
    <ParsedInput
      inputMode="decimal"
      {...props}
      className={cn("text-right tabular-nums", className)}
      parse={(text) => parseAmount(text, kind)}
      format={(value) => formatAmount(value, kind)}
    />
  );
}
