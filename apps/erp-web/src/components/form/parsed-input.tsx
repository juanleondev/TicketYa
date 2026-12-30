"use client";

import { type ComponentProps, useState } from "react";
import { Input } from "@/components/ui/input";

export interface ParsedInputProps extends Omit<ComponentProps<"input">, "value" | "onChange" | "onBlur"> {
  /** A normalized value, or the text as typed while it is not valid. */
  value: string;
  /**
   * Every change, with the normalized value. Text that cannot be read arrives as it is, so that the
   * validation rejects it: keeping the last good value would save something else than what is on
   * the screen.
   */
  onChange: (value: string) => void;
  onBlur?: () => void;
}

interface Props extends ParsedInputProps {
  /** Null when the text is not valid. */
  parse: (text: string) => string | null;
  format: (value: string) => string;
}

/** Text input for values people write in several ways: it shows the normalized one on leaving. */
export function ParsedInput({ value, onChange, onBlur, parse, format, ...props }: Props) {
  // What is being typed, untouched until the user leaves the field.
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      autoComplete="off"
      {...props}
      value={draft ?? format(value)}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        onChange(parse(text) ?? text.trim());
      }}
      onBlur={() => {
        setDraft(null);
        onBlur?.();
      }}
    />
  );
}
