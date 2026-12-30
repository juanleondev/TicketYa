"use client";

import { useQueries, useQuery } from "@tanstack/react-query";
import { SUNAT_UNITS } from "@ticketya/erp-api/schemas/product-catalogs";
import type { Product } from "@ticketya/erp-api/schemas/products";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef } from "react";
import { AmountInput } from "@/components/form/amount-input";
import { SearchInput } from "@/components/form/search-input";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { formatMoney, formatQuantity } from "@/lib/amounts";
import { parseResponse } from "@/lib/api";
import {
  type CheckedDraft,
  type Draft,
  type DraftLine,
  freeLine,
  hasStock,
  type LineErrors,
  MAX_LINES,
  oneMore,
  parseQuantity,
  priceWarnings,
  productLine,
  stockLeft,
  type UnitCode,
} from "@/lib/sales-document";
import { cn } from "@/lib/utils";

const COLUMNS = "md:grid-cols-[minmax(0,1fr)_6rem_8rem_7rem_2.25rem]";

type Found = Product & { stock: string | null };

export function DocumentLines({
  draft: { lines, currency },
  checked,
  showErrors,
  branch,
  igvPercentage,
  rate,
  onChange,
}: {
  draft: Draft;
  checked: CheckedDraft;
  showErrors: boolean;
  branch: { id: string; name: string };
  igvPercentage: string;
  /** Soles per unit of the currency; null when it is not known. */
  rate: string | null;
  onChange: (change: (lines: DraftLine[]) => DraftLine[]) => void;
}) {
  const { api, session } = useWorkspace();
  const id = useId();
  const search = useRef<HTMLInputElement>(null);
  // The line to go to once it is drawn, and which of its fields.
  const goTo = useRef<{ key: string; field: "description" | "quantity" } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: it looks for the line after each change.
  useEffect(() => {
    if (goTo.current) focus(goTo.current.key, goTo.current.field);
    goTo.current = null;
  }, [lines]);
  const fieldId = (key: string, field: string) => `${id}-${key}-${field}`;
  function focus(key: string, field: "description" | "quantity") {
    const input = document.getElementById(fieldId(key, field));
    if (input instanceof HTMLInputElement) {
      input.focus();
      input.select();
    }
  }

  // Sales take their stock from the default warehouse of the branch.
  const warehouses = useQuery({
    queryKey: ["warehouses", branch.id],
    queryFn: async () => (await parseResponse(api.warehouses.$get({ query: { branchId: branch.id } }))).warehouses,
  });
  const warehouseId = warehouses.data?.find(({ isDefault }) => isDefault)?.id;
  const quantityIn = (places: { warehouseId: string; quantity: string }[]) =>
    warehouseId ? (places.find((place) => place.warehouseId === warehouseId)?.quantity ?? "0") : null;

  const productIds = [...new Set(lines.flatMap(({ product }) => (hasStock(product) ? product.id : [])))];
  const balances = useQueries({
    queries: productIds.map((productId) => ({
      queryKey: ["stock", productId],
      // One request for each product: not again each time they come back to the window.
      refetchOnWindowFocus: false,
      queryFn: () => parseResponse(api.stock[":id"].$get({ param: { id: productId } })),
    })),
  });
  const stock = Object.fromEntries(
    productIds.flatMap((productId, index) => {
      const data = balances[index]?.data;
      const quantity = data ? quantityIn(data.warehouses) : null;
      return quantity === null ? [] : [[productId, quantity]];
    }),
  );
  const left = stockLeft(lines, stock);

  async function find(q: string): Promise<Found[]> {
    const [{ products }, found] = await Promise.all([
      parseResponse(api.products.$get({ query: { q, pageSize: "10" } })),
      // It only informs: without it, products are found all the same. More of them, as it also has deactivated ones.
      parseResponse(api.stock.$get({ query: { q, pageSize: "50", branchId: branch.id } })).catch(() => null),
    ]);
    return products.map((product) => {
      const row = found?.stock.find((item) => item.product.id === product.id);
      return { ...product, stock: row && hasStock(product) ? quantityIn(row.warehouses) : null };
    });
  }

  function add({ stock: _, ...product }: Found, scanned: boolean) {
    const existing = lines.find((line) => line.product?.id === product.id);
    const quantity = existing && parseQuantity(existing.quantity);
    // The focus stays in the search for the next code, which would otherwise be typed as a quantity.
    if (scanned && existing && quantity) return set(existing.key, { quantity: formatQuantity(oneMore(quantity)) });
    // Most likely they want more of it, and two lines of the same would go unnoticed.
    if (existing) return focus(existing.key, "quantity");
    if (full) return;
    const line = productLine(product, currency);
    if (!scanned) goTo.current = { key: line.key, field: "quantity" };
    onChange((current) => [...current, line]);
  }
  function addFree() {
    const line = freeLine();
    goTo.current = { key: line.key, field: "description" };
    onChange((current) => [...current, line]);
  }
  const set = (key: string, changes: Partial<DraftLine>) =>
    onChange((current) => current.map((line) => (line.key === key ? { ...line, ...changes } : line)));

  const full = lines.length >= MAX_LINES;
  const nothing = showErrors && lines.length === 0;
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap gap-2">
        <div className="min-w-60 flex-1">
          <SearchInput<Found>
            inputRef={search}
            label="Agregar producto"
            placeholder="Busca por descripción, marca o código"
            queryKey={["product", branch.id, warehouseId ?? ""]}
            search={find}
            itemKey={(product) => product.id}
            itemLabel={(product) => product.name}
            renderItem={(product) => (
              <>
                <span className="grid min-w-0 flex-1">
                  <span className="truncate font-medium">{product.name}</span>
                  <span className="truncate text-muted-foreground text-xs">
                    {[product.brand?.name, product.sku ?? product.code].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <span className="grid shrink-0 text-right tabular-nums">
                  <span>{product.listPrice ? formatMoney(product.listPrice, "PEN") : "Sin precio"}</span>
                  {product.stock === null ? null : (
                    <span
                      className={cn("text-xs", Number(product.stock) > 0 ? "text-muted-foreground" : "text-warning")}
                    >
                      Stock: {formatQuantity(product.stock)}
                    </span>
                  )}
                </span>
              </>
            )}
            none="Ningún producto coincide. Puedes agregar una línea libre."
            invalid={nothing}
            describedBy={nothing ? `${id}-nothing` : undefined}
            isExact={({ code, sku, barcode, previousCode }, text) =>
              [code, sku, barcode, previousCode].some((own) => own?.toLowerCase() === text.toLowerCase())
            }
            onChoose={add}
          />
        </div>
        <Button variant="outline" size="lg" className="h-11 lg:h-9" onClick={addFree} disabled={full}>
          <PlusIcon /> Línea libre
        </Button>
      </div>
      {full ? <p className="text-sm text-warning">Un comprobante tiene como máximo {MAX_LINES} líneas.</p> : null}
      {lines.length === 0 ? (
        <p
          id={`${id}-nothing`}
          role={nothing ? "alert" : undefined}
          className={cn("text-sm", nothing ? "text-destructive" : "text-muted-foreground")}
        >
          {nothing ? "Agrega al menos un producto." : "Todavía no agregas productos."}
        </p>
      ) : (
        <div>
          <div aria-hidden className={cn("hidden gap-3 pb-2 text-muted-foreground text-xs md:grid", COLUMNS)}>
            <span>Descripción</span>
            <span className="text-right">Cantidad</span>
            <span className="text-right">Precio</span>
            <span className="text-right">Importe</span>
          </div>
          <ul aria-label="Líneas" className="divide-y border-y">
            {lines.map((line, index) => (
              <Line
                key={line.key}
                line={line}
                number={index + 1}
                fieldId={(field) => fieldId(line.key, field)}
                errors={(showErrors && checked.lineErrors[line.key]) || {}}
                total={checked.lineTotals[line.key]}
                currency={currency}
                notes={notesOf(line)}
                onChange={(changes) => set(line.key, changes)}
                onRemove={() => {
                  onChange((current) => current.filter(({ key }) => key !== line.key));
                  search.current?.focus();
                }}
                onDone={() => search.current?.focus()}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  );

  function notesOf(line: DraftLine): ReactNode {
    const { product } = line;
    if (!product) return "Sin producto: no descuenta stock y queda por revisar.";
    const rest = left[product.id];
    const available = stock[product.id];
    const short = rest !== undefined && Number(rest) < 0;
    const facts = [
      product.sku ?? product.code,
      product.unit.name,
      available === undefined ? null : `Stock: ${formatQuantity(available)}`,
      currency === "USD" && product.listPrice ? `Lista: ${formatMoney(product.listPrice, "PEN")}` : null,
    ];
    return (
      <>
        {facts.filter(Boolean).join(" · ")}
        {short ? (
          <span className="block text-warning">No alcanza: el stock quedaría en {formatQuantity(rest)}.</span>
        ) : null}
        {priceWarnings(line, { roles: session.roles, igvPercentage, currency, rate }).map((warning) => (
          <span key={warning} className="block text-warning">
            {warning}.
          </span>
        ))}
      </>
    );
  }
}

function Line({
  line,
  number,
  fieldId,
  errors,
  total,
  currency,
  notes,
  onChange,
  onRemove,
  onDone,
}: {
  line: DraftLine;
  number: number;
  fieldId: (field: string) => string;
  errors: LineErrors;
  total: string | undefined;
  currency: Draft["currency"];
  notes: ReactNode;
  onChange: (changes: Partial<DraftLine>) => void;
  onRemove: () => void;
  onDone: () => void;
}) {
  const enter = (event: KeyboardEvent) => {
    // On to the next product, without the mouse.
    if (event.key === "Enter" && !event.nativeEvent.isComposing) onDone();
  };
  const field = (
    name: "description" | "quantity" | "unitPrice",
    label: string,
    control: (props: object) => ReactNode,
  ) => (
    <div className="grid content-start gap-1">
      <label htmlFor={fieldId(name)} className="text-muted-foreground text-xs md:sr-only">
        {label}
      </label>
      {control({
        id: fieldId(name),
        value: line[name],
        className: "h-11 lg:h-9",
        "aria-invalid": errors[name] ? true : undefined,
        "aria-describedby": errors[name] ? `${fieldId(name)}-error` : undefined,
        onKeyDown: enter,
      })}
      {errors[name] ? (
        <p id={`${fieldId(name)}-error`} className="text-destructive text-xs">
          {errors[name]}
        </p>
      ) : null}
    </div>
  );
  return (
    <li className={cn("grid grid-cols-2 gap-3 py-3", COLUMNS)} aria-label={`Línea ${number}`}>
      <div className="col-span-2 min-w-0 md:col-span-1">
        {line.product ? (
          <p className="font-medium text-sm">{line.product.name}</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-[1fr_9rem]">
            {field("description", "Descripción", (props) => (
              <Input
                {...props}
                autoComplete="off"
                maxLength={500}
                onChange={(event) => onChange({ description: event.target.value })}
              />
            ))}
            <div className="grid content-start gap-1">
              <label htmlFor={fieldId("unit")} className="text-muted-foreground text-xs md:sr-only">
                Unidad
              </label>
              <NativeSelect
                id={fieldId("unit")}
                className="h-11 w-full lg:h-9"
                value={line.unit}
                onChange={(event) => onChange({ unit: event.target.value as UnitCode })}
              >
                {Object.entries(SUNAT_UNITS).map(([code, name]) => (
                  <NativeSelectOption key={code} value={code}>
                    {name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          </div>
        )}
        <div className="mt-1 text-muted-foreground text-xs">{notes}</div>
      </div>
      {field("quantity", "Cantidad", (props) => (
        <AmountInput {...props} kind="quantity" value={line.quantity} onChange={(quantity) => onChange({ quantity })} />
      ))}
      {field("unitPrice", "Precio", (props) => (
        <AmountInput
          {...props}
          kind="price"
          currency={currency}
          value={line.unitPrice}
          onChange={(unitPrice) => onChange({ unitPrice })}
        />
      ))}
      <p className="self-center text-right font-medium text-sm tabular-nums md:self-start md:pt-2.5">
        <span className="sr-only">Importe: </span>
        {total ? formatMoney(total, currency) : "—"}
      </p>
      <Button
        variant="ghost"
        size="icon-lg"
        className="size-11 justify-self-end text-muted-foreground lg:size-9"
        aria-label={`Quitar línea ${number}`}
        onClick={onRemove}
      >
        <Trash2Icon />
      </Button>
    </li>
  );
}
