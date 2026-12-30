"use client";

import { SearchIcon } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { DateInput } from "@/components/form/date-input";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { isIsoDate } from "@/lib/dates";

const onEnter = (run: () => void) => (event: KeyboardEvent) => {
  if (event.key === "Enter") run();
};

// Text fields own what is typed; see `resetKey` in `useListState`.

/** Searches a moment after the last key, or at once with Enter and on leaving the field. */
export function SearchFilter({ label, onChange }: { label: string; onChange: (value: string) => void }) {
  const [text, setText] = useState("");
  const sent = useRef("");
  const search = () => {
    if (text.trim() === sent.current) return;
    sent.current = text.trim();
    onChange(sent.current);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only typing starts the wait.
  useEffect(() => {
    const timer = setTimeout(search, 350);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <div className="relative min-w-56 flex-1 sm:max-w-sm">
      <SearchIcon
        className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground"
        aria-hidden="true"
      />
      <Input
        type="search"
        aria-label={label}
        placeholder={label}
        maxLength={100}
        className="pl-8"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={search}
        onKeyDown={onEnter(search)}
      />
    </div>
  );
}

export interface SelectFilterProps {
  label: string;
  /** Label of each value. */
  options: Readonly<Record<string, string>>;
  /** Label of not filtering, when "Todo" would not be true. */
  all?: string;
}

export function SelectFilter({
  label,
  options,
  all = "Todo",
  value,
  onChange,
}: SelectFilterProps & { value: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="text-muted-foreground text-sm">
        {label}
      </label>
      <NativeSelect id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        <NativeSelectOption value="">{all}</NativeSelectOption>
        {Object.entries(options).map(([option, text]) => (
          <NativeSelectOption key={option} value={option}>
            {text}
          </NativeSelectOption>
        ))}
        {/* It was deleted, or the options did not load: it still filters. */}
        {value && !Object.hasOwn(options, value) ? (
          <NativeSelectOption value={value}>No disponible</NativeSelectOption>
        ) : null}
      </NativeSelect>
    </div>
  );
}

/** A day, applied on leaving the field or with Enter, not while it is half typed. */
export function DateFilter({
  label,
  initial = "",
  onChange,
}: {
  label: string;
  initial?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(initial);
  const sent = useRef(initial);
  const valid = draft === "" || isIsoDate(draft);
  const [touched, setTouched] = useState(false);
  const send = (day: string) => {
    if (day === sent.current) return;
    sent.current = day;
    onChange(day);
  };
  const apply = () => {
    setTouched(true);
    // Not a date: it stops filtering, rather than going on with a day that is not on the screen.
    send(valid ? draft : "");
  };
  const failed = touched && !valid;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="text-muted-foreground text-sm">
        {label}
      </label>
      <DateInput
        id={id}
        value={draft}
        onChange={(next) => {
          setDraft(next);
          setTouched(false);
        }}
        onPick={send}
        onBlur={apply}
        onKeyDown={onEnter(apply)}
        aria-invalid={failed}
        aria-describedby={failed ? `${id}-error` : undefined}
      />
      {failed ? (
        <p id={`${id}-error`} role="alert" className="text-destructive text-xs">
          Usa dd/mm/aaaa
        </p>
      ) : null}
    </div>
  );
}
