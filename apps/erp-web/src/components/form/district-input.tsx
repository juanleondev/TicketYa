"use client";

import { Combobox } from "@base-ui/react/combobox";
import { findDistrict, formatDistrict, searchDistricts } from "@ticketya/shared/ubigeo";
import { type ComponentProps, useMemo, useRef, useState } from "react";
import { Input } from "@/components/ui/input";

interface DistrictInputProps extends Omit<ComponentProps<"input">, "value" | "onChange" | "onBlur" | "defaultValue"> {
  /** The six digits of the INEI, or empty. Without it, the field keeps its own, starting with `defaultValue`. */
  value?: string | null;
  defaultValue?: string | null;
  onChange?: (code: string | null) => void;
  onBlur?: () => void;
}

/** A code that is not in our list is shown as it is, never hidden or replaced. */
const labelOf = (code: string) => {
  const district = findDistrict(code);
  return district ? formatDistrict(district) : code;
};

/** A district, found by any of its names: "miraf lima". The form gets its code (ubigeo), also as `name` in a `FormData`. */
export function DistrictInput({
  value,
  defaultValue = null,
  onChange,
  onBlur,
  onKeyDown,
  name,
  disabled,
  readOnly,
  className,
  ...props
}: DistrictInputProps) {
  const [own, setOwn] = useState(defaultValue);
  const change = (code: string | null) => {
    setOwn(code);
    onChange?.(code);
  };
  const [text, setText] = useState("");
  const highlighted = useRef<string | undefined>(undefined);
  const found = useMemo(() => searchDistricts(text, 30).map(({ code }) => code), [text]);
  return (
    <Combobox.Root<string>
      name={name}
      value={(value === undefined ? own : value) || null}
      onValueChange={change}
      onInputValueChange={setText}
      items={found}
      filteredItems={found}
      itemToStringLabel={labelOf}
      autoHighlight
      onItemHighlighted={(code) => {
        highlighted.current = code;
      }}
      openOnInputClick={false}
      disabled={disabled}
      readOnly={readOnly}
    >
      <Combobox.Input
        placeholder="Escribe el distrito"
        autoComplete="off"
        {...props}
        render={<Input className={className} />}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          // Leaving with Tab takes the highlighted one, as Enter does, instead of dropping what was typed.
          if (event.key === "Tab" && !event.shiftKey && highlighted.current) change(highlighted.current);
          onKeyDown?.(event);
        }}
        onBlur={onBlur}
      />
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} className="z-50 w-(--anchor-width) min-w-64">
          <Combobox.Popup className="max-h-72 overflow-y-auto overscroll-contain rounded-lg bg-popover p-1 text-popover-foreground text-sm shadow-md ring-1 ring-foreground/10">
            <Combobox.Empty className="px-2 py-2 text-muted-foreground empty:hidden">
              {text.trim() ? "Ningún distrito se llama así." : null}
            </Combobox.Empty>
            <Combobox.List>
              {(code: string) => (
                <Combobox.Item
                  key={code}
                  value={code}
                  className="flex min-h-9 cursor-default items-center rounded-md px-2 py-1 outline-none data-highlighted:bg-secondary data-highlighted:text-secondary-foreground"
                >
                  {labelOf(code)}
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
