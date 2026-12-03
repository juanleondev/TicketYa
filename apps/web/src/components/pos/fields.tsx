"use client";

import type { Cents } from "@ticketya/shared";
import { type ChangeEvent, type ComponentProps, type FocusEvent, type KeyboardEvent, useState } from "react";
import { Input } from "@/components/ui/input";
import { centsToInput, formatQuantity, parseQuantity, parseSoles } from "@/lib/pos/money";

type CommitInputProps<T> = Omit<ComponentProps<typeof Input>, "value" | "onChange" | "defaultValue"> & {
  value: T;
  onCommit: (value: T) => void;
};

/**
 * Text input that edits a parsed value: free typing while focused, committed
 * on blur or Enter. Invalid text reverts to the current value, and the shown
 * text always reflects the committed (possibly clamped) value afterwards.
 */
function useCommitInput<T>(
  value: T,
  onCommit: (value: T) => void,
  parse: (text: string) => T | null,
  format: (value: T) => string,
) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const parsed = parse(draft);
    if (parsed !== null && parsed !== value) onCommit(parsed);
    setDraft(null);
  };
  return {
    value: draft ?? format(value),
    onChange: (event: ChangeEvent<HTMLInputElement>) => setDraft(event.target.value),
    onFocus: (event: FocusEvent<HTMLInputElement>) => event.target.select(),
    onBlur: commit,
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      // Blurring commits.
      if (event.key === "Enter") {
        event.currentTarget.blur();
      } else if (event.key === "Escape") {
        setDraft(null);
      }
    },
  };
}

/** Amount in soles; the value is céntimos. */
export function MoneyInput({ value, onCommit, ...props }: CommitInputProps<Cents>) {
  const input = useCommitInput(value, onCommit, parseSoles, centsToInput);
  return <Input inputMode="decimal" autoComplete="off" {...props} {...input} />;
}

/** Positive quantity with up to 3 decimals. */
export function QuantityInput({ value, onCommit, ...props }: CommitInputProps<number>) {
  const input = useCommitInput(value, onCommit, parseQuantity, formatQuantity);
  return <Input inputMode="decimal" autoComplete="off" {...props} {...input} />;
}
