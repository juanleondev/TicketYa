"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProductStock } from "@ticketya/erp-api/schemas/stock";
import type { SendTransferRequest } from "@ticketya/erp-api/schemas/stock-transfers";
import { XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { EmptyState, ErrorState, PageHeader } from "@/components/common";
import { AmountInput } from "@/components/form/amount-input";
import { Field, FormError, SaveButton } from "@/components/form/fields";
import { moveWithKeys } from "@/components/form/form-keys";
import { useLeaveGuard } from "@/components/form/leave-guard";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { parseAmount } from "@/lib/amounts";
import { parseResponse } from "@/lib/api";
import { useSaveKey } from "@/lib/save-key";
import { formatQuantity, isNegative, namePlaces, subtract } from "@/lib/stock";
import { canMoveStock, checkQuantity } from "@/lib/transfers";
import { BackLink } from "./back-link";
import { type Places, placesQuery } from "./places";
import { ProductSearch } from "./product-search";
import { refreshStock } from "./refresh-stock";

export function NewTransfer() {
  const { api, session, readOnly } = useWorkspace();
  const places = useQuery(placesQuery(api));
  return (
    <>
      <BackLink href="/inventory/transfers">Traslados</BackLink>
      <PageHeader title="Nuevo traslado" description="Sale de tu almacén ahora y entra al otro cuando lo reciban." />
      {content()}
    </>
  );

  function content() {
    if (!canMoveStock(session.roles)) {
      return <EmptyState title="No puedes enviar traslados" description="Lo hace el dueño o quien ve el almacén." />;
    }
    if (places.isError && !places.data) return <ErrorState error={places.error} onRetry={places.refetch} />;
    if (!places.data) return <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;
    // With what was typed on the screen, changing the branch must not lose it: the button is disabled instead.
    return <TransferForm places={places.data} readOnly={readOnly} />;
  }
}

interface Line extends ProductStock {
  /** As typed. */
  sent: string;
}

function TransferForm({ places, readOnly }: { places: Places; readOnly: string | null }) {
  const { api, branch } = useWorkspace();
  const router = useRouter();
  const client = useQueryClient();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const keyOf = useSaveKey();
  const [chosenFrom, setFrom] = useState("");
  const [chosenTo, setTo] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  // Nothing is marked as wrong before the first attempt to send.
  const [attempts, setAttempts] = useState(0);
  const [focusOn, setFocusOn] = useState<{ productId: string } | null>(null);

  const open = {
    branches: places.branches.filter(({ active }) => active),
    warehouses: places.warehouses.filter(({ active }) => active),
  };
  const own = branch ? namePlaces(open.branches, open.warehouses, branch.id) : [];
  const from = own.find((place) => place.id === chosenFrom) ?? own[0];
  const others = namePlaces(open.branches, open.warehouses).filter((place) => place.id !== from?.id);
  const to = others.find((place) => place.id === chosenTo) ?? (others.length === 1 ? others[0] : undefined);
  const changed = lines.length > 0 || note !== "";

  const send = useMutation({
    mutationFn: (json: SendTransferRequest) => parseResponse(api["stock-transfers"].$post({ json }, keyOf(json))),
    // Also when it fails: it may be sent, with only the answer lost.
    onSettled: () => refreshStock(client),
  });
  const guard = useLeaveGuard(changed && !send.isSuccess);

  const errors = {
    to: to ? null : "Elige a dónde va.",
    lines: lines.length > 0 ? null : "Agrega al menos un producto.",
  };
  const show = attempts > 0;

  function add(found: ProductStock) {
    send.reset();
    const { id: productId } = found.product;
    setLines((current) =>
      current.some((line) => line.product.id === productId) ? current : [...current, { ...found, sent: "" }],
    );
    setFocusOn({ productId });
  }
  useEffect(() => {
    if (!focusOn) return;
    const input = document.getElementById(`${id}-${focusOn.productId}`);
    input?.focus();
    if (input instanceof HTMLInputElement) input.select();
  }, [focusOn, id]);
  useEffect(() => {
    if (attempts > 0) form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [attempts]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (send.isPending || send.isSuccess || readOnly) return;
    setAttempts((count) => count + 1);
    if (!from || !to || lines.length === 0 || lines.some((line) => checkQuantity(line.sent))) return;
    const json = {
      fromWarehouseId: from.id,
      toWarehouseId: to.id,
      note: note.trim() || null,
      lines: lines.map(({ product, sent }) => ({
        productId: product.id,
        quantity: parseAmount(sent, "quantity") ?? sent,
      })),
    };
    send.mutate(json, { onSuccess: ({ transfer }) => router.push(`/inventory/transfers/${transfer.id}`) });
  }

  return (
    <form ref={form} className="grid gap-6" onSubmit={submit} onKeyDown={moveWithKeys} noValidate>
      <fieldset disabled={send.isPending || send.isSuccess} className="grid gap-6">
        <div className="grid gap-4 rounded-xl border bg-card p-4 sm:grid-cols-2 md:p-6">
          <Field label="Sale de" htmlFor={`${id}-from`} hint={branch ? `Sucursal ${branch.name}` : undefined}>
            <NativeSelect
              id={`${id}-from`}
              className="h-11 w-full lg:h-9"
              value={from?.id ?? ""}
              disabled={own.length === 0}
              onChange={(event) => setFrom(event.target.value)}
            >
              {own.map((place) => (
                <NativeSelectOption key={place.id} value={place.id}>
                  {place.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Llega a" htmlFor={`${id}-to`} error={(show && errors.to) || undefined}>
            <NativeSelect
              id={`${id}-to`}
              className="h-11 w-full lg:h-9"
              value={to?.id ?? ""}
              aria-invalid={(show && Boolean(errors.to)) || undefined}
              aria-describedby={show && errors.to ? `${id}-to-error` : undefined}
              onChange={(event) => setTo(event.target.value)}
            >
              <NativeSelectOption value="" disabled>
                {others.length === 0 ? "No hay otro almacén" : "Elige un almacén"}
              </NativeSelectOption>
              {others.map((place) => (
                <NativeSelectOption key={place.id} value={place.id}>
                  {place.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <div className="sm:col-span-2">
            <Field label="Nota (opcional)" htmlFor={`${id}-note`}>
              <Input
                id={`${id}-note`}
                className="h-11 lg:h-9"
                autoComplete="off"
                maxLength={500}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </Field>
          </div>
        </div>

        <section aria-label="Productos" className="grid gap-4 rounded-xl border bg-card p-4 md:p-6">
          <h2 className="font-semibold text-lg">Productos</h2>
          {lines.length > 0 ? (
            <ul className="divide-y">
              {lines.map((line) => (
                <LineRow
                  key={line.product.id}
                  inputId={`${id}-${line.product.id}`}
                  line={line}
                  available={line.warehouses.find(({ warehouseId }) => warehouseId === from?.id)?.quantity ?? "0"}
                  error={show ? checkQuantity(line.sent) : null}
                  onChange={(sent) => {
                    send.reset();
                    setLines((current) =>
                      current.map((other) => (other.product.id === line.product.id ? { ...other, sent } : other)),
                    );
                  }}
                  onRemove={() => {
                    setLines((current) => current.filter((other) => other.product.id !== line.product.id));
                    search.current?.focus();
                  }}
                />
              ))}
            </ul>
          ) : null}
          <Field
            label="Agregar producto"
            htmlFor={`${id}-search`}
            error={(show && errors.lines) || undefined}
            hint="Con un lector de códigos también funciona."
          >
            <ProductSearch id={`${id}-search`} ref={search} onPick={add} />
          </Field>
        </section>
      </fieldset>
      <FormError error={send.error} />
      <div className="flex flex-wrap items-center justify-end gap-3">
        {readOnly ? <p className="text-sm text-warning">{readOnly}</p> : null}
        <SaveButton pending={send.isPending || send.isSuccess} disabled={readOnly !== null}>
          Enviar traslado
        </SaveButton>
      </div>
      {guard.dialog}
    </form>
  );
}

function LineRow({
  inputId,
  line: { product, sent },
  available,
  error,
  onChange,
  onRemove,
}: {
  inputId: string;
  line: Line;
  available: string;
  error: string | null;
  onChange: (sent: string) => void;
  onRemove: () => void;
}) {
  const quantity = parseAmount(sent, "quantity");
  const left = quantity === null ? null : subtract(available, quantity);
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 first:pt-0">
      <div className="min-w-48 flex-1">
        <label htmlFor={inputId} className="font-medium">
          {product.name}
        </label>
        <p className="text-muted-foreground text-sm tabular-nums">
          {product.code} · Hay {formatQuantity(available)} {product.unit.name}
        </p>
        {left && isNegative(left) ? (
          <p role="status" className="text-sm text-warning tabular-nums">
            No alcanza: quedaría en {formatQuantity(left)}.
          </p>
        ) : null}
        {error ? (
          <p id={`${inputId}-error`} role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <AmountInput
          kind="quantity"
          id={inputId}
          className="h-11 w-32"
          placeholder="Cantidad"
          value={sent}
          onChange={onChange}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${inputId}-error` : undefined}
        />
        <Button
          type="button"
          variant="ghost"
          className="size-11"
          aria-label={`Quitar ${product.name}`}
          onClick={onRemove}
        >
          <XIcon />
        </Button>
      </div>
    </li>
  );
}
