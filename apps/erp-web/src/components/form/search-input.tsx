"use client";

import { Combobox } from "@base-ui/react/combobox";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { apiErrorMessage } from "@/lib/api";

/**
 * Looks for something in the API while typing, and gives the one that was chosen. It keeps nothing: afterwards it is
 * empty again, ready for the next one.
 */
export function SearchInput<Item>({
  id,
  inputRef,
  label,
  placeholder,
  queryKey,
  search,
  itemKey,
  itemLabel,
  renderItem,
  isExact,
  onChoose,
  none,
  invalid = false,
  describedBy,
}: {
  id?: string;
  inputRef?: Ref<HTMLInputElement>;
  /** For who does not see it, when there is no visible label. */
  label?: string;
  placeholder: string;
  /** Whatever decides the results besides the text. */
  queryKey: readonly string[];
  search: (text: string) => Promise<Item[]>;
  itemKey: (item: Item) => string;
  itemLabel: (item: Item) => string;
  renderItem: (item: Item) => ReactNode;
  /** Whether the text is a code of the item. Then Enter takes it without waiting to see it, as a scanner does. */
  isExact?: (item: Item, text: string) => boolean;
  onChoose: (item: Item) => void;
  /** When nothing is found. */
  none: string;
  invalid?: boolean;
  describedBy?: string;
}) {
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState(false);
  const wanted = typed.trim();
  const [text, setText] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setText(wanted), 250);
    return () => clearTimeout(timer);
  }, [wanted]);
  const results = useQuery({
    queryKey: ["search", ...queryKey, text],
    queryFn: () => search(text),
    enabled: text !== "",
    // Prices and stock change: the next search asks again.
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  // Never those of another text: Enter would take the wrong one.
  const current = text === wanted && results.isSuccess && !results.isFetching;
  const items = current ? results.data : [];
  const highlighted = useRef<Item | undefined>(undefined);

  function choose(item: Item) {
    setTyped("");
    setEntered(null);
    onChoose(item);
  }
  // The text that was there when Enter was pressed, before its results arrived.
  const [entered, setEntered] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each text, when its results are there.
  useEffect(() => {
    if (!current || entered !== wanted) return;
    setEntered(null);
    const [first] = items;
    // Nobody saw the others: without a doubt about which one, or the list waits open.
    if (first && (items.length === 1 || isExact?.(first, wanted))) choose(first);
  }, [current, entered, wanted]);

  return (
    <Combobox.Root<Item>
      value={null}
      onValueChange={(item, { reason }) => {
        if (reason !== "item-press" || item === null) return;
        choose(item);
      }}
      inputValue={typed}
      onInputValueChange={(next, { reason }) => {
        // Base UI also writes here on its own, such as on leaving the field.
        if (reason !== "input-change") return;
        setTyped(next);
        setEntered(null);
      }}
      open={open && wanted !== ""}
      onOpenChange={setOpen}
      items={items}
      filteredItems={items}
      itemToStringLabel={itemLabel}
      autoHighlight
      onItemHighlighted={(item) => {
        highlighted.current = item;
      }}
      openOnInputClick
    >
      <Combobox.Input
        id={id}
        ref={inputRef}
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        placeholder={placeholder}
        autoComplete="off"
        maxLength={100}
        render={<Input className="h-11 lg:h-9" />}
        onKeyDown={(event) => {
          if (event.key === "Enter" && wanted && !(current && open && highlighted.current)) {
            // Base UI would close the list, and it would not open again with the results.
            event.preventBaseUIHandler();
            event.preventDefault();
            setOpen(true);
            setText(wanted);
            setEntered(wanted);
            return;
          }
          if (event.key !== "Escape") return;
          event.preventBaseUIHandler();
          if (typed) event.stopPropagation();
          setTyped("");
        }}
      />
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} className="z-50 w-(--anchor-width) min-w-72">
          <Combobox.Popup className="max-h-80 overflow-y-auto overscroll-contain rounded-lg bg-popover p-1 text-popover-foreground text-sm shadow-md ring-1 ring-foreground/10">
            <Combobox.Status className="px-2 py-2 text-muted-foreground empty:hidden">
              {results.isError && text === wanted
                ? apiErrorMessage(results.error)
                : !current
                  ? "Buscando…"
                  : items.length === 0
                    ? none
                    : null}
            </Combobox.Status>
            <Combobox.List>
              {(item: Item) => (
                <Combobox.Item
                  key={itemKey(item)}
                  value={item}
                  className="flex min-h-11 cursor-default items-center gap-3 rounded-md px-2 py-1.5 outline-none data-highlighted:bg-secondary data-highlighted:text-secondary-foreground lg:min-h-9"
                >
                  {renderItem(item)}
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
