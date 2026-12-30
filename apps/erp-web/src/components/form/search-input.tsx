"use client";

import { Combobox } from "@base-ui/react/combobox";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { apiErrorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";

export interface SearchItem {
  id: string;
  name: string;
}

interface SearchInputProps<Item extends SearchItem>
  extends Omit<ComponentProps<"input">, "value" | "onChange" | "onBlur" | "defaultValue" | "children"> {
  value: Item | null;
  onChange: (item: Item | null) => void;
  /** Identifies what is searched in the cache. */
  queryKey: string;
  /** The first ones that match. The text arrives without spaces around, and never empty. */
  search: (text: string) => Promise<Item[]>;
  /** An option of the list. Its name, by default. */
  children?: (item: Item) => ReactNode;
  /** When nothing matches. */
  empty: string;
  /** Registers the one that is missing, with what was typed. Enter does it when nothing matches. */
  onCreate?: (text: string) => void;
  /** In a filter: text that was not chosen puts back the one that filters. In a form it is an error. */
  dropOnLeave?: boolean;
}

const NOT_CHOSEN = "Elige una opción de la lista.";

/**
 * One of many, such as a supplier, found by typing. The list only offers what matches the text on the
 * screen, so Enter never takes something from an older search. Text that was not chosen stays there
 * and makes the field invalid: dropping it would save the form without it.
 */
export function SearchInput<Item extends SearchItem>({
  value,
  onChange,
  queryKey,
  search,
  children = ({ name }) => name,
  empty,
  onCreate,
  dropOnLeave,
  className,
  onKeyDown,
  disabled,
  readOnly,
  ...props
}: SearchInputProps<Item>) {
  // What is being typed, until one is chosen.
  const [typed, setTyped] = useState<string | null>(null);
  const [wanted, setWanted] = useState("");
  const [open, setOpen] = useState(false);
  const [left, setLeft] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const highlighted = useRef<Item | undefined>(undefined);
  // Someone else chose another one, such as the one that was just registered.
  const [last, setLast] = useState(value?.id);
  if (value?.id !== last) {
    setLast(value?.id);
    setTyped(null);
  }

  const text = typed?.trim() ?? "";
  useEffect(() => {
    const timer = setTimeout(() => setWanted(text), 250);
    return () => clearTimeout(timer);
  }, [text]);
  const results = useQuery({
    queryKey: ["search", queryKey, wanted],
    queryFn: () => search(wanted),
    enabled: wanted !== "",
    placeholderData: keepPreviousData,
    // Someone may have just registered it.
    staleTime: 0,
  });
  const ready = wanted === text && !results.isPlaceholderData && results.data !== undefined;
  const items = ready && text ? results.data : [];

  const choose = (item: Item | null) => {
    setTyped(null);
    setOpen(false);
    onChange(item);
  };
  const create = () => {
    setTyped(null);
    setOpen(false);
    onCreate?.(text);
  };
  useEffect(() => {
    input.current?.setCustomValidity(typed === null ? "" : NOT_CHOSEN);
  }, [typed]);
  const wrong = left && typed !== null;

  return (
    <div>
      <Combobox.Root<Item>
        value={value}
        onValueChange={(item, { reason }) => {
          if (reason === "item-press") choose(item);
        }}
        inputValue={typed ?? value?.name ?? ""}
        onInputValueChange={(next, { reason }) => {
          // Base UI also writes here on its own, on leaving the field.
          if (reason !== "input-change") return;
          setLeft(false);
          setOpen(true);
          // Typed and deleted: it is the chosen one again.
          if (next.trim()) setTyped(next === value?.name ? null : next);
          else if (value) choose(null);
          else setTyped(null);
        }}
        open={open && text !== ""}
        onOpenChange={setOpen}
        items={items}
        filteredItems={items}
        itemToStringLabel={({ name }) => name}
        isItemEqualToValue={(a, b) => a.id === b.id}
        autoHighlight
        onItemHighlighted={(item) => {
          highlighted.current = item;
        }}
        openOnInputClick={false}
        disabled={disabled}
        readOnly={readOnly}
      >
        <Combobox.Input
          autoComplete="off"
          {...props}
          ref={input}
          render={<Input className={className} />}
          aria-invalid={wrong || props["aria-invalid"]}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            onKeyDown?.(event);
            if (event.key === "Tab" && !event.shiftKey && typed !== null && items.length > 0 && highlighted.current) {
              choose(highlighted.current);
            }
            if (event.key === "Enter" && typed !== null && open && items[0] && !highlighted.current) {
              // The pointer went over the list and took the highlight with it.
              event.preventDefault();
              event.preventBaseUIHandler();
              choose(items[0]);
            } else if (event.key === "Enter" && typed !== null && !(open && items.length > 0)) {
              // Still searching, or nothing to take: the form must not go on, nor the list close, without it.
              event.preventDefault();
              event.preventBaseUIHandler();
              if (ready && open && onCreate) return create();
              setOpen(true);
              if (ready) setLeft(true);
            }
            if (event.key !== "Escape") return;
            // Base UI would delete the value. First back to it, then the key is for the dialog.
            event.preventBaseUIHandler();
            if (typed === null) return;
            event.stopPropagation();
            setTyped(null);
          }}
          onBlur={() => {
            if (dropOnLeave) setTyped(null);
            else setLeft(true);
          }}
        />
        <Combobox.Portal>
          <Combobox.Positioner sideOffset={4} className="z-50 w-(--anchor-width) min-w-72">
            <Combobox.Popup className="max-h-72 overflow-y-auto overscroll-contain rounded-lg bg-popover p-1 text-popover-foreground text-sm shadow-md ring-1 ring-foreground/10">
              {items.length === 0 ? (
                <p
                  role="status"
                  className={cn("px-2 py-2 text-muted-foreground", results.isError && "text-destructive")}
                >
                  {ready ? empty : results.isError ? apiErrorMessage(results.error) : "Buscando…"}
                </p>
              ) : null}
              {ready && items.length === 0 && onCreate ? (
                <button
                  type="button"
                  tabIndex={-1}
                  // Keeps the focus in the field, whose blur would close the list before the click.
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={create}
                  className="flex min-h-9 w-full items-center rounded-md bg-secondary px-2 py-1 text-left text-secondary-foreground"
                >
                  Registrarlo ahora (Enter)
                </button>
              ) : null}
              <Combobox.List>
                {(item: Item) => (
                  <Combobox.Item
                    key={item.id}
                    value={item}
                    className="flex min-h-9 cursor-default items-center rounded-md px-2 py-1 outline-none data-highlighted:bg-secondary data-highlighted:text-secondary-foreground"
                  >
                    {children(item)}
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
