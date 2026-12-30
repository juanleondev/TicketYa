"use client";

import type { ProductStock } from "@ticketya/erp-api/schemas/stock";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { AmountInput } from "@/components/form/amount-input";
import { Field } from "@/components/form/fields";
import { ProductSearch } from "@/components/inventory/product-search";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { parseAmount } from "@/lib/amounts";
import {
  type Errors,
  GOODS_UNITS,
  type GuideLine,
  MAX_LINES,
  type SoldLine,
  soldLine,
  type UnitCode,
} from "@/lib/guide-form";
import { formatQuantity, isNegative, subtract } from "@/lib/stock";

/** The goods of a guide: products, found by name or with a reader, or free text. */
export function GuideLines({
  lines,
  errors,
  warehouseId,
  sold,
  onChange,
  onBusy,
}: {
  lines: GuideLine[];
  errors: Errors;
  /** Where they leave from. Null when they do not leave now, or it is not known. */
  warehouseId: string | null;
  /** What a factura or a boleta has left to send: no other product fits. */
  sold?: readonly SoldLine[];
  onChange: (change: (lines: GuideLine[]) => GuideLine[]) => void;
  /** Whether a code is still being looked for: what is issued then would be without it. */
  onBusy: (busy: boolean) => void;
}) {
  const id = useId();
  const search = useRef<HTMLInputElement>(null);
  const free = useRef<HTMLButtonElement>(null);
  const [focusOn, setFocusOn] = useState<{ key: string; field: "quantity" | "description" } | null>(null);
  useEffect(() => {
    if (!focusOn) return;
    const input = document.getElementById(`${id}-${focusOn.key}-${focusOn.field}`);
    input?.focus();
    if (input instanceof HTMLInputElement) input.select();
  }, [focusOn, id]);
  // For the answers of the codes, which may arrive after others changed the lines.
  const latest = useRef(lines);
  useEffect(() => {
    latest.current = lines;
  }, [lines]);
  const full = lines.length >= MAX_LINES;

  /** Each reading of a code is one more unit. Chosen from the list, its quantity is typed. */
  function add(found: ProductStock, scanned: boolean) {
    const line = latest.current.find((other) => other.found?.product.id === found.product.id);
    if (!line && latest.current.length >= MAX_LINES) return false;
    // One more of what cannot be read is not known: the search says that it is missing.
    if (scanned && line?.quantity.trim() && parseAmount(line.quantity, "quantity") === null) return false;
    const key = line?.key ?? crypto.randomUUID();
    onChange((current) => {
      const existing = current.find((other) => other.found?.product.id === found.product.id);
      if (!existing) {
        return [...current, { key, found, description: "", unit: "NIU", quantity: scanned ? "1" : "" }];
      }
      const typed = existing.quantity.trim() === "" ? "0" : parseAmount(existing.quantity, "quantity");
      const quantity = scanned && typed !== null ? subtract(typed, "-1") : existing.quantity;
      return current.map((other) => (other === existing ? { ...other, found, quantity } : other));
    });
    if (!scanned) setFocusOn({ key, field: "quantity" });
  }
  const removed = sold?.filter(({ productId }) => !lines.some((line) => line.sold?.productId === productId)) ?? [];
  function putBack(product: SoldLine) {
    const line = soldLine(product);
    onChange((current) => [...current, line]);
    setFocusOn({ key: line.key, field: "quantity" });
  }
  function addFree() {
    const key = crypto.randomUUID();
    onChange((current) => [...current, { key, found: null, description: "", unit: "NIU", quantity: "" }]);
    setFocusOn({ key, field: "description" });
  }
  const set = (key: string, changes: Partial<GuideLine>) =>
    onChange((current) => current.map((line) => (line.key === key ? { ...line, ...changes } : line)));

  return (
    <div className="grid gap-4">
      {lines.length > 0 ? (
        <ul aria-label="Productos de la guía" className="divide-y">
          {lines.map((line, index) => {
            const inputId = (field: string) => `${id}-${line.key}-${field}`;
            const error = (field: string) => errors[`${line.key}.${field}`];
            const control = (field: string) => ({
              id: inputId(field),
              "aria-invalid": error(field) ? true : undefined,
              "aria-describedby": error(field) ? `${inputId(field)}-error` : undefined,
            });
            const name = line.found?.product.name ?? line.sold?.description;
            return (
              <li key={line.key} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 first:pt-0">
                {line.found ? (
                  <Product found={line.found} quantity={line.quantity} warehouseId={warehouseId} />
                ) : line.sold ? (
                  <div className="min-w-48 flex-1">
                    <p className="font-medium">{line.sold.description}</p>
                    <p className="text-muted-foreground text-sm tabular-nums">
                      {line.sold.code ? `${line.sold.code} · ` : ""}
                      Por enviar: {formatQuantity(line.sold.quantity)} {line.sold.unitName}
                    </p>
                    {line.sold.certain === line.sold.quantity ? null : (
                      <p className="text-sm text-warning tabular-nums">
                        Una parte se devolvió. Si no había salido, solo quedan {formatQuantity(line.sold.certain)}.
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="grid min-w-48 flex-1 gap-2 sm:grid-cols-[minmax(0,1fr)_12rem]">
                    <Field label="Descripción" htmlFor={inputId("description")} error={error("description")}>
                      <Input
                        {...control("description")}
                        autoComplete="off"
                        maxLength={500}
                        className="h-11 lg:h-9"
                        value={line.description}
                        onChange={(event) => set(line.key, { description: event.target.value })}
                      />
                    </Field>
                    <Field label="Unidad" htmlFor={inputId("unit")}>
                      <NativeSelect
                        id={inputId("unit")}
                        className="h-11 w-full lg:h-9"
                        value={line.unit}
                        onChange={(event) => set(line.key, { unit: event.target.value as UnitCode })}
                      >
                        {GOODS_UNITS.map(([code, label]) => (
                          <NativeSelectOption key={code} value={code}>
                            {label}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    </Field>
                    <p className="text-muted-foreground text-xs sm:col-span-2">Sin producto: no descuenta stock.</p>
                  </div>
                )}
                <div className="w-32">
                  <Field label="Cantidad" htmlFor={inputId("quantity")} error={error("quantity")}>
                    <AmountInput
                      {...control("quantity")}
                      aria-label={name ? `Cantidad de ${name}` : undefined}
                      kind="quantity"
                      className="h-11 lg:h-9"
                      value={line.quantity}
                      onChange={(quantity) => set(line.key, { quantity })}
                      onKeyDown={(event) => {
                        // On to the next product, without the mouse.
                        if (event.key === "Enter" && !event.nativeEvent.isComposing) search.current?.focus();
                      }}
                    />
                  </Field>
                </div>
                <Button
                  variant="ghost"
                  size="icon-lg"
                  className="mt-5 size-11 text-muted-foreground lg:size-9"
                  aria-label={`Quitar ${name ?? `línea ${index + 1}`}`}
                  onClick={() => {
                    onChange((current) => current.filter(({ key }) => key !== line.key));
                    (search.current ?? free.current)?.focus();
                  }}
                >
                  <Trash2Icon />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {full ? <p className="text-sm text-warning">Una guía tiene como máximo {MAX_LINES} líneas.</p> : null}
      {sold ? (
        errors.lines ? (
          <p role="alert" className="text-destructive text-sm">
            {errors.lines}
          </p>
        ) : null
      ) : (
        <Field
          label="Agregar producto"
          htmlFor={`${id}-search`}
          error={errors.lines}
          hint="Con un lector de códigos, cada lectura suma 1."
        >
          <ProductSearch
            id={`${id}-search`}
            ref={search}
            onPick={add}
            onBusy={onBusy}
            aria-invalid={errors.lines ? true : undefined}
            aria-describedby={errors.lines ? `${id}-search-error` : undefined}
          />
        </Field>
      )}
      {removed.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {removed.map((product) => (
            <Button
              key={product.productId}
              variant="outline"
              size="lg"
              className="h-11 lg:h-9"
              onClick={() => putBack(product)}
            >
              <PlusIcon /> {product.description}
            </Button>
          ))}
        </div>
      ) : null}
      <Button
        ref={free}
        variant="outline"
        size="lg"
        className="h-11 w-fit lg:h-9"
        aria-invalid={sold && errors.lines ? true : undefined}
        disabled={full}
        onClick={addFree}
      >
        <PlusIcon /> Línea libre
      </Button>
    </div>
  );
}

function Product({
  found: { product, warehouses },
  quantity,
  warehouseId,
}: {
  found: ProductStock;
  quantity: string;
  warehouseId: string | null;
}) {
  const available = warehouseId && (warehouses.find((row) => row.warehouseId === warehouseId)?.quantity ?? "0");
  const typed = parseAmount(quantity, "quantity");
  const left = available && typed !== null ? subtract(available, typed) : null;
  return (
    <div className="min-w-48 flex-1">
      <p className="font-medium">{product.name}</p>
      <p className="text-muted-foreground text-sm tabular-nums">
        {product.sku ?? product.code} ·{" "}
        {available ? `Hay ${formatQuantity(available)} ${product.unit.name}` : product.unit.name}
      </p>
      {left && isNegative(left) ? (
        <p role="status" className="text-sm text-warning tabular-nums">
          No alcanza: quedaría en {formatQuantity(left)}.
        </p>
      ) : null}
    </div>
  );
}
