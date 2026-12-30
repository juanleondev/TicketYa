"use client";

import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import type { CountDetail, CountLine, SaveCountLinesRequest } from "@ticketya/erp-api/schemas/stock-counts";
import { Trash2Icon } from "lucide-react";
import { type FormEvent, type Ref, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { AmountInput } from "@/components/form/amount-input";
import { Field, FormError, SaveButton, Section } from "@/components/form/fields";
import { moveWithKeys } from "@/components/form/form-keys";
import { useLeaveGuard } from "@/components/form/leave-guard";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { apiErrorMessage, apiErrorStatus, parseResponse } from "@/lib/api";
import { useSaveKey } from "@/lib/save-key";
import { formatQuantity } from "@/lib/stock";
import { addEntry, type CountEntry, countRequest, MAX_ENTRIES } from "@/lib/stock-counts";
import { checkQuantity } from "@/lib/transfers";
import { cn } from "@/lib/utils";
import { ProductSearch } from "./product-search";
import { refreshStock } from "./refresh-stock";

/** The API's answer when what a line replaces is not what was shown. */
const REPLACED = 412;

/** Whether the API refused it until that product is counted again. Other conflicts are not solved by that. */
const asksAgain = (error: unknown, name: string) =>
  apiErrorStatus(error) === 409 &&
  [`"${name}"`, "Cuéntalo de nuevo"].every((part) => apiErrorMessage(error).includes(part));

export interface EntriesHandle {
  /** Goes to the quantity of a product of the list. */
  add: (line: CountLine) => void;
}

/**
 * What is being counted, until it is saved. Each product keeps the moment it was typed: the API compares it with the
 * stock of then, whatever is sold before saving.
 */
export function CountEntries({
  ref,
  count: { id: countId, status },
  offset,
  here,
  onUnsaved,
}: {
  ref: Ref<EntriesHandle>;
  count: CountDetail;
  /** Of the clock of the server. */
  offset: number | null;
  /** They may count now. Otherwise it only shows what they had not saved. */
  here: boolean;
  onUnsaved: (count: number) => void;
}) {
  const { api } = useWorkspace();
  const client = useQueryClient();
  const keyOf = useSaveKey();
  const id = useId();
  const [entries, setEntries] = useState<readonly CountEntry[]>([]);
  const [attempts, setAttempts] = useState(0);
  const [searching, setSearching] = useState(false);
  const [done, setDone] = useState<readonly CountEntry[] | null>(null);
  const [saved, setSaved] = useState("");
  // Several codes may arrive before the next render.
  const latest = useRef(entries);
  function change(next: readonly CountEntry[]) {
    latest.current = next;
    setEntries(next);
  }
  const form = useRef<HTMLFormElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [focusOn, setFocusOn] = useState<{ productId: string } | null>(null);
  const now = () => (offset === null ? null : new Date(Date.now() + offset).toISOString());

  // A code still being looked up is not saved either.
  const unsaved = entries.length + (searching ? 1 : 0);
  useEffect(() => onUnsaved(unsaved), [unsaved, onUnsaved]);
  useEffect(() => {
    const input = focusOn && document.getElementById(`${id}-${focusOn.productId}`);
    if (!(input instanceof HTMLInputElement)) return;
    input.focus();
    input.select();
  }, [focusOn, id]);
  useEffect(() => {
    if (attempts > 0) form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [attempts]);

  // What the count already has of each one: saving replaces it.
  const lookups = useQueries({
    queries: entries.map(({ product }) => ({
      queryKey: ["stock-count-line", countId, product.id],
      refetchOnWindowFocus: false,
      queryFn: async () => {
        const query = { q: product.code, state: "counted", pageSize: "100" } as const;
        const { lines } = await parseResponse(api["stock-counts"][":id"].lines.$get({ param: { id: countId }, query }));
        return lines.find((line) => line.product.id === product.id)?.countedQuantity ?? null;
      },
    })),
  });

  const before = new Map(
    entries.flatMap(({ product }, index) => {
      const quantity = lookups[index]?.data;
      return quantity ? [[product.id, quantity] as const] : [];
    }),
  );

  const save = useMutation({
    mutationFn: ({ json }: { json: SaveCountLinesRequest; sent: readonly CountEntry[] }) =>
      parseResponse(api["stock-counts"][":id"].lines.$put({ param: { id: countId }, json }, keyOf(json))),
    onSuccess: (_, { json: { lines }, sent }) => {
      setDone(sent);
      setAttempts(0);
      if (lines[0]?.quantity === null) setSaved("Se quitó del conteo.");
      else setSaved(lines.length === 1 ? "Se guardó 1 producto." : `Se guardaron ${lines.length} productos.`);
      for (const { productId, quantity } of lines)
        client.setQueryData(["stock-count-line", countId, productId], quantity);
    },
    onError: (error) => {
      // Someone else counted one of them: what they are about to replace is shown now.
      if (apiErrorStatus(error) === REPLACED) client.invalidateQueries({ queryKey: ["stock-count-line", countId] });
    },
    onSettled: () => {
      refreshStock(client);
      client.invalidateQueries({ queryKey: ["stock-count", countId] });
    },
  });
  // What was read or typed while it was being saved stays. A code still being looked up adds to what was saved.
  useEffect(() => {
    if (!done || searching) return;
    setDone(null);
    latest.current = latest.current.filter((entry) => !done.includes(entry));
    setEntries(latest.current);
  }, [done, searching]);
  const guard = useLeaveGuard(entries.length > 0);
  /** Of the last save, not of the one on its way. */
  function clear() {
    if (!save.isPending) save.reset();
  }

  /** `false` when it was not taken. */
  function add(product: CountEntry["product"], scanned: boolean) {
    const next = addEntry(latest.current, product, scanned, now());
    if (!next) return false;
    clear();
    change(next);
    if (!scanned) {
      // An empty quantity is not a mistake yet.
      setAttempts(0);
      setFocusOn({ productId: product.id });
    }
    return true;
  }
  useImperativeHandle(ref, () => ({ add: ({ product }) => add(product, false) }));
  function type(productId: string, quantity: string) {
    clear();
    const countedAt = now();
    change(latest.current.map((entry) => (entry.product.id === productId ? { ...entry, quantity, countedAt } : entry)));
  }
  const busy = save.isPending || searching || !here;
  function takeOut(entry: CountEntry, replaces: string) {
    if (busy) return;
    // With its time, or taking it out again another day would be the same request as this one.
    const line = { productId: entry.product.id, quantity: null, replaces, countedAt: entry.countedAt ?? undefined };
    save.mutate({ json: { lines: [line] }, sent: [entry] });
    search.current?.focus();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setAttempts((count) => count + 1);
    const json = countRequest(entries, before);
    if (!json) return;
    save.mutate({ json, sent: entries });
    // Ready for the next code, whatever the answer is.
    search.current?.focus();
  }

  if (!here && entries.length === 0) return null;
  return (
    <Section title="Contar" description="Busca un producto o léelo con el lector, y escribe cuánto hay.">
      <form
        ref={form}
        onSubmit={submit}
        onKeyDown={(event) => {
          // With nothing to look for, it stays: the next code read must not be typed as a quantity.
          if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && event.target === search.current) {
            event.preventDefault();
          }
          moveWithKeys(event);
        }}
        noValidate
      >
        <div className="grid min-w-0 gap-4">
          {here ? (
            <Field label="Producto" htmlFor={`${id}-search`} hint="Con un lector de códigos, cada lectura suma 1.">
              <ProductSearch
                id={`${id}-search`}
                ref={search}
                onPick={({ product: { id, code, name, unit } }, scanned) =>
                  add({ id, code, name, unit: unit.name }, scanned)
                }
                onBusy={setSearching}
              />
            </Field>
          ) : null}
          {entries.length >= MAX_ENTRIES ? (
            <p className="text-sm text-warning">Guarda lo contado para seguir: van {MAX_ENTRIES} productos.</p>
          ) : null}
          {entries.length > 0 ? (
            <ul aria-label="Por guardar" className="divide-y border-y">
              {entries.map((entry) => (
                <Entry
                  key={entry.product.id}
                  inputId={`${id}-${entry.product.id}`}
                  entry={entry}
                  before={before.get(entry.product.id) ?? null}
                  busy={busy}
                  saving={save.isPending}
                  // The API may ask to count one again, and there may be the same.
                  recount={asksAgain(save.error, entry.product.name)}
                  error={attempts > 0 ? checkQuantity(entry.quantity, { zero: true }) : null}
                  onChange={(quantity) => type(entry.product.id, quantity)}
                  onTakeOut={(replaces) => takeOut(entry, replaces)}
                  onRemove={() => {
                    clear();
                    change(latest.current.filter(({ product }) => product.id !== entry.product.id));
                    search.current?.focus();
                  }}
                  onDone={() => search.current?.focus()}
                />
              ))}
            </ul>
          ) : null}
          <FormError error={save.error} />
          {entries.length > 0 ? (
            <div className="flex flex-wrap items-center justify-end gap-3">
              {here ? null : (
                <p className="text-sm text-warning">
                  {status === "open"
                    ? "Vuelve a la sucursal del conteo para guardar esto."
                    : "El conteo se cerró y esto no se guardó."}
                </p>
              )}
              <SaveButton pending={save.isPending} disabled={busy}>
                Guardar lo contado
              </SaveButton>
            </div>
          ) : save.isSuccess ? (
            <p role="status" className="text-sm text-success">
              {saved}
            </p>
          ) : null}
        </div>
        {guard.dialog}
      </form>
    </Section>
  );
}

const LINK = "min-h-6 font-medium underline underline-offset-2";

function Entry({
  inputId,
  entry: { product, quantity },
  before,
  busy,
  saving,
  recount,
  error,
  onChange,
  onTakeOut,
  onRemove,
  onDone,
}: {
  inputId: string;
  entry: CountEntry;
  /** What the count already has of it. */
  before: string | null;
  /** Nothing can be saved now. */
  busy: boolean;
  /** It may be on its way. */
  saving: boolean;
  recount: boolean;
  error: string | null;
  onChange: (quantity: string) => void;
  /** Of the count, as if nobody had counted it. */
  onTakeOut: (before: string) => void;
  onRemove: () => void;
  onDone: () => void;
}) {
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3">
      <div className="min-w-48 flex-1">
        <label htmlFor={inputId} className="font-medium text-sm">
          {product.name}
        </label>
        <p className="text-muted-foreground text-xs tabular-nums">
          {product.code} · {product.unit}
        </p>
        {before === null ? null : (
          <p className="text-warning text-xs tabular-nums">
            Ya se contó {formatQuantity(before)}: esto lo reemplaza. Cuenta todo lo que hay.{" "}
            <button type="button" className={LINK} disabled={busy} onClick={() => onTakeOut(before)}>
              Quitar del conteo
            </button>
          </p>
        )}
        {recount && quantity.trim() !== "" ? (
          <button type="button" className={cn(LINK, "text-xs")} onClick={() => onChange(quantity)}>
            Lo conté de nuevo y hay {quantity}
          </button>
        ) : null}
        {error ? (
          <p id={`${inputId}-error`} role="alert" className="text-destructive text-xs">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <AmountInput
          id={inputId}
          kind="quantity"
          className="h-11 w-32"
          placeholder="Cuánto hay"
          value={quantity}
          onChange={onChange}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
            // On to the next product, without the mouse.
            event.preventDefault();
            onDone();
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${inputId}-error` : undefined}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          className="size-11 text-muted-foreground"
          aria-label={`Quitar ${product.name}`}
          disabled={saving}
          onClick={onRemove}
        >
          <Trash2Icon />
        </Button>
      </div>
    </li>
  );
}
