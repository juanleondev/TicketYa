"use client";

import { Combobox } from "@base-ui/react/combobox";
import { findDistrict, formatDistrict, searchDistricts } from "@ticketya/shared/ubigeo";
import { type ComponentProps, useEffect, useMemo, useRef, useState } from "react";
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

const NOT_CHOSEN = "Elige el distrito de la lista.";

/**
 * A district, found by any of its names: "miraf lima". The form gets its code (ubigeo), also as
 * `name` in a `FormData`. Text that is not a district stays there and makes the field invalid:
 * dropping it would save the form without a district, or with the previous one.
 */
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
  const code = (value === undefined ? own : value) || null;
  // What is being typed, until it is one of the list.
  const [typed, setTyped] = useState<string | null>(null);
  const [left, setLeft] = useState(false);
  // Someone else chose another one, such as what SUNAT has: what was being typed no longer counts.
  const [last, setLast] = useState(code);
  if (code !== last) {
    setLast(code);
    setTyped(null);
  }
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const highlighted = useRef<string | undefined>(undefined);
  const found = useMemo(() => (typed === null ? [] : searchDistricts(typed, 30).map((item) => item.code)), [typed]);

  const choose = (next: string | null) => {
    setTyped(null);
    setOwn(next);
    onChange?.(next);
  };
  useEffect(() => {
    input.current?.setCustomValidity(typed === null ? "" : NOT_CHOSEN);
  }, [typed]);
  const wrong = left && typed !== null;

  return (
    <div>
      <Combobox.Root<string>
        name={name}
        value={code}
        onValueChange={(next, { reason }) => {
          if (reason === "item-press") choose(next);
        }}
        inputValue={typed ?? (code ? labelOf(code) : "")}
        onInputValueChange={(text, { reason }) => {
          // Base UI also writes here on its own: on leaving the field, the previous district or nothing.
          if (reason !== "input-change") return;
          setLeft(false);
          if (text.trim()) setTyped(text);
          else choose(null);
        }}
        open={open && typed !== null}
        onOpenChange={setOpen}
        items={found}
        filteredItems={found}
        itemToStringLabel={labelOf}
        autoHighlight
        onItemHighlighted={(item) => {
          highlighted.current = item;
        }}
        openOnInputClick={false}
        disabled={disabled}
        readOnly={readOnly}
      >
        <Combobox.Input
          placeholder="Escribe el distrito"
          autoComplete="off"
          {...props}
          ref={input}
          render={<Input className={className} />}
          aria-invalid={wrong || props["aria-invalid"]}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            onKeyDown?.(event);
            // Leaving with Tab takes the highlighted one, as Enter does.
            if (event.key === "Tab" && !event.shiftKey && typed !== null && highlighted.current) {
              choose(highlighted.current);
            }
            // Nothing to take: say so, as the form does not go on.
            if (event.key === "Enter" && typed !== null && !(open && found.length > 0)) setLeft(true);
            if (event.key !== "Escape") return;
            // Base UI would delete the district. First back to it, then the key is for the dialog.
            event.preventBaseUIHandler();
            if (typed === null) return;
            event.stopPropagation();
            setTyped(null);
          }}
          onBlur={() => {
            setLeft(true);
            // Only one is called like that: there is nothing to choose.
            if (typed !== null && found.length === 1 && found[0]) choose(found[0]);
            onBlur?.();
          }}
        />
        <Combobox.Portal>
          <Combobox.Positioner sideOffset={4} className="z-50 w-(--anchor-width) min-w-64">
            <Combobox.Popup className="max-h-72 overflow-y-auto overscroll-contain rounded-lg bg-popover p-1 text-popover-foreground text-sm shadow-md ring-1 ring-foreground/10">
              <Combobox.Empty className="px-2 py-2 text-muted-foreground empty:hidden">
                {found.length === 0 ? "Ningún distrito se llama así." : null}
              </Combobox.Empty>
              <Combobox.List>
                {(item: string) => (
                  <Combobox.Item
                    key={item}
                    value={item}
                    className="flex min-h-9 cursor-default items-center rounded-md px-2 py-1 outline-none data-highlighted:bg-secondary data-highlighted:text-secondary-foreground"
                  >
                    {labelOf(item)}
                  </Combobox.Item>
                )}
              </Combobox.List>
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>
      {wrong ? (
        <p role="alert" className="mt-1.5 text-destructive text-xs">
          {NOT_CHOSEN}
        </p>
      ) : null}
    </div>
  );
}
