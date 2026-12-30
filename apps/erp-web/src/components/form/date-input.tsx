"use client";

import { CalendarIcon } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { formatDate, isIsoDate, parseDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { ParsedInput, type ParsedInputProps } from "./parsed-input";

interface DateInputProps extends ParsedInputProps {
  /** A day chosen in the calendar, or `""` with its "Borrar", which is a finished answer, unlike each key. */
  onPick?: (value: string) => void;
}

/**
 * A day, `YYYY-MM-DD`, always shown as dd/mm/aaaa. The browser's own date input follows the language
 * of each computer, so the same digits could mean another day.
 */
export function DateInput({ className, onPick, ...props }: DateInputProps) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <div className={cn("relative w-36", className)}>
      <ParsedInput
        inputMode="numeric"
        placeholder="dd/mm/aaaa"
        {...props}
        className="pr-9 tabular-nums"
        parse={parseDate}
        format={formatDate}
      />
      {/* Only opens the calendar of the browser. */}
      <input
        ref={picker}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 opacity-0"
        value={isIsoDate(props.value) ? props.value : ""}
        onChange={(event) => {
          props.onChange(event.target.value);
          onPick?.(event.target.value);
        }}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        // Out of the keyboard's way: typing the date is faster.
        tabIndex={-1}
        disabled={props.disabled || props.readOnly}
        className="absolute inset-y-0 right-0.5 my-auto text-muted-foreground"
        aria-label="Abrir calendario"
        onClick={() => picker.current?.showPicker()}
      >
        <CalendarIcon />
      </Button>
    </div>
  );
}
