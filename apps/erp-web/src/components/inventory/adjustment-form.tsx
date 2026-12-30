"use client";

import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProductStock } from "@ticketya/erp-api/schemas/stock";
import type { CreateAdjustmentRequest } from "@ticketya/erp-api/schemas/stock-adjustments";
import { Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { BackLink, EmptyState, ErrorState, PageHeader } from "@/components/common";
import { AmountInput } from "@/components/form/amount-input";
import { Field, FormError, SaveButton, Section, TextField } from "@/components/form/fields";
import { moveWithKeys } from "@/components/form/form-keys";
import { useLeaveGuard } from "@/components/form/leave-guard";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { parseAmount } from "@/lib/amounts";
import { apiErrorStatus, InputError, parseResponse } from "@/lib/api";
import type { Branch } from "@/lib/branches";
import { formatQuantity, isNegative, subtract } from "@/lib/stock";
import {
  ADJUSTMENTS_PATH,
  type AdjustmentLine,
  adjustmentRequest,
  DIRECTIONS,
  type Direction,
  MAX_LINES,
  oppositeLines,
  stockAfter,
} from "@/lib/stock-adjustments";
import { canMoveStock, checkQuantity } from "@/lib/transfers";
import { cn } from "@/lib/utils";
import { AdjustmentLoader } from "./adjustment-details";
import { ProductSearch } from "./product-search";
import { refreshStock } from "./refresh-stock";

interface Start {
  branchId: string;
  warehouse: { id: string; name: string };
  reason: string;
  lines: AdjustmentLine[];
}

/** An empty one, or the opposite of another, which is how a mistake is corrected. */
export function NewAdjustment({ from }: { from?: string }) {
  const { company, session } = useWorkspace();
  return (
    <>
      <BackLink href={ADJUSTMENTS_PATH}>Ajustes</BackLink>
      <PageHeader
        title="Nuevo ajuste"
        description={
          from
            ? "Pusimos lo contrario del otro ajuste. Cambia lo que haga falta antes de guardar."
            : "Mueve el stock apenas lo guardas, y no se puede editar después."
        }
      />
      {content()}
    </>
  );

  function content() {
    if (!company) {
      return (
        <EmptyState title="Primero registra los datos de tu empresa" description="Están en Configuración, Empresa." />
      );
    }
    if (!canMoveStock(session.roles)) {
      return <EmptyState title="No puedes ajustar el stock" description="Pídeselo al dueño o a alguien de almacén." />;
    }
    if (!from) return <AdjustmentEditor />;
    return (
      <AdjustmentLoader id={from}>
        {(wrong) => (
          <AdjustmentEditor
            key={wrong.id}
            start={{
              branchId: wrong.branchId,
              warehouse: wrong.warehouse,
              reason: `Corrige el ajuste ${wrong.number}`,
              lines: oppositeLines(wrong),
            }}
          />
        )}
      </AdjustmentLoader>
    );
  }
}

/** What is being written. Above whatever changes with the branch of the header, so that choosing another loses nothing. */
function useDraft(start?: Start) {
  const { api } = useWorkspace();
  const client = useQueryClient();
  // The same for every attempt, also with other data: after a lost answer that would move the stock twice.
  const [key] = useState(() => crypto.randomUUID());
  /** The warehouse of each branch. */
  const [places, setPlaces] = useState<Record<string, string>>(start ? { [start.branchId]: start.warehouse.id } : {});
  const [lines, setLines] = useState<AdjustmentLine[]>(start?.lines ?? []);
  const [reason, setReason] = useState(start?.reason ?? "");
  const [changed, setChanged] = useState(false);
  const save = useMutation({
    mutationFn: async (json: CreateAdjustmentRequest) => {
      try {
        return await parseResponse(api["stock-adjustments"].$post({ json }, { headers: { "Idempotency-Key": key } }));
      } catch (error) {
        // An earlier attempt was saved, its answer was lost, and something changed since.
        if (apiErrorStatus(error) !== 422) throw error;
        throw new InputError("El ajuste ya se registró con lo que escribiste antes. Búscalo en la lista de ajustes.");
      }
    },
    // Also after an error: it may have been saved, with only the answer lost.
    onSettled: () => {
      refreshStock(client);
      client.invalidateQueries({ queryKey: ["stock"] });
    },
  });
  const guard = useLeaveGuard(changed && !save.isSuccess);
  return { places, setPlaces, lines, setLines, reason, setReason, setChanged, save, guard };
}
type AdjustmentDraft = ReturnType<typeof useDraft>;

function AdjustmentEditor({ start }: { start?: Start }) {
  const { branch, readOnly } = useWorkspace();
  const draft = useDraft(start);
  return (
    <>
      {content()}
      {draft.guard.dialog}
    </>
  );

  function content() {
    if (readOnly || !branch) return <EmptyState title="No puedes ajustar aquí" description={readOnly ?? undefined} />;
    if (start && start.branchId !== branch.id) {
      return <EmptyState title="Ese ajuste es de otra sucursal" description="Elígela arriba para corregirlo." />;
    }
    return <AdjustmentForm branch={branch} draft={draft} />;
  }
}

/** What there is of a product in a warehouse. */
const stockIn = ({ warehouses }: ProductStock, id: string) =>
  warehouses.find(({ warehouseId }) => warehouseId === id)?.quantity ?? "0.0000";

/** Waits for the warehouses, so that the stock on the screen is of the one that will move. */
function AdjustmentForm({ branch, draft }: { branch: Branch; draft: AdjustmentDraft }) {
  const { api } = useWorkspace();
  const warehouses = useQuery({
    queryKey: ["warehouses", branch.id],
    queryFn: async () => (await parseResponse(api.warehouses.$get({ query: { branchId: branch.id } }))).warehouses,
  });
  const { places, setPlaces } = draft;
  const first = warehouses.data?.find(({ isDefault }) => isDefault) ?? warehouses.data?.[0];
  const missing = first && !places[branch.id] ? first.id : null;
  // Kept from the start: if another becomes the default one, or this one is closed, the user must notice.
  useEffect(() => {
    if (missing) setPlaces((current) => ({ ...current, [branch.id]: missing }));
  }, [missing, branch.id, setPlaces]);
  if (!warehouses.data || missing) {
    if (warehouses.isError && !warehouses.data)
      return <ErrorState error={warehouses.error} onRetry={warehouses.refetch} />;
    return <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;
  }
  return <AdjustmentFields branch={branch} draft={draft} warehouses={warehouses.data} />;
}

function AdjustmentFields({
  branch,
  draft: { places, setPlaces, lines, setLines, reason, setReason, setChanged, save, guard },
  warehouses,
}: {
  branch: Branch;
  draft: AdjustmentDraft;
  warehouses: readonly { id: string; name: string; isDefault: boolean }[];
}) {
  const { api } = useWorkspace();
  const router = useRouter();
  const id = useId();
  // Nothing is marked as wrong before the first attempt. Each one looks for what is.
  const [attempts, setAttempts] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const search = useRef<HTMLInputElement>(null);
  // The product whose quantity comes next, once its line is drawn.
  const goTo = useRef<string | null>(null);
  const quantityId = (productId: string) => `${id}-${productId}-quantity`;

  const warehouse = warehouses.find((row) => row.id === places[branch.id]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: it looks for the line after each change.
  useEffect(() => {
    if (goTo.current) focusQuantity(goTo.current);
    goTo.current = null;
  }, [lines]);
  function focusQuantity(productId: string) {
    const input = document.getElementById(quantityId(productId));
    if (!(input instanceof HTMLInputElement)) return;
    input.focus();
    input.select();
  }
  useEffect(() => {
    if (attempts > 0) form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [attempts]);

  const balances = useQueries({
    queries: lines.map(({ product }) => ({
      queryKey: ["stock", product.id],
      // One request for each product: not again each time they come back to the window.
      refetchOnWindowFocus: false,
      queryFn: () => parseResponse(api.stock[":id"].$get({ param: { id: product.id } })),
    })),
  });

  const [searching, setSearching] = useState(false);
  const saving = save.isPending || save.isSuccess;
  // Locking the fields takes the focus away.
  useEffect(() => {
    if (save.isError) form.current?.querySelector<HTMLElement>("[type=submit]")?.focus();
  }, [save.isError]);

  if (warehouses.length === 0) {
    return <EmptyState title={`${branch.name} no tiene almacenes`} description="Agrégalos en Configuración." />;
  }
  const request = warehouse ? adjustmentRequest(warehouse.id, reason, lines) : null;
  const showErrors = attempts > 0;
  const nothing = showErrors && lines.length === 0;
  const full = lines.length >= MAX_LINES;

  function change(next: (current: AdjustmentLine[]) => AdjustmentLine[]) {
    setChanged(true);
    setLines(next);
  }
  const set = (productId: string, changes: Partial<AdjustmentLine>) =>
    change((current) => current.map((line) => (line.product.id === productId ? { ...line, ...changes } : line)));

  /** Each reading of a code is one more unit. Chosen from the list, its quantity is typed. */
  function add({ product: { id, code, sku, name, unit } }: ProductStock, scanned: boolean) {
    if (saving) return;
    if (!scanned) goTo.current = id;
    // Several codes may arrive before the next render.
    change((current) => {
      const line = current.find(({ product }) => product.id === id);
      if (!line) {
        if (current.length >= MAX_LINES) return current;
        const added = { id, code: sku ?? code, name, unit: unit.name };
        // Most have several that go the same way.
        const direction = current.at(-1)?.direction ?? "out";
        return [...current, { product: added, direction, quantity: scanned ? "1" : "" }];
      }
      const typed = line.quantity.trim() === "" ? "0" : parseAmount(line.quantity, "quantity");
      const quantity = scanned && typed !== null ? subtract(typed, "-1") : line.quantity;
      return current.map((other) => (other === line ? { ...line, quantity } : other));
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || searching) return;
    setAttempts((count) => count + 1);
    if (!request) return;
    save.mutate(request, {
      onSuccess: ({ adjustment }) => router.replace(`${ADJUSTMENTS_PATH}/${adjustment.id}`),
    });
  }

  return (
    <form ref={form} onSubmit={submit} onKeyDown={moveWithKeys} onChange={() => setChanged(true)} noValidate>
      {/* Locked while it saves: what is typed then would be lost when the form closes. */}
      <fieldset disabled={saving} className="grid min-w-0 gap-4">
        <Section title="Datos">
          <div className="grid gap-4 md:grid-cols-2">
            <Field
              label="Almacén"
              htmlFor="warehouse"
              hint={`De ${branch.name}.`}
              error={warehouse ? undefined : "El almacén que tenías se cerró. Elige otro."}
            >
              <NativeSelect
                id="warehouse"
                className="h-11 w-full lg:h-9"
                value={warehouse?.id ?? ""}
                aria-invalid={warehouse ? undefined : true}
                aria-describedby={warehouse ? undefined : "warehouse-error"}
                onChange={(event) => setPlaces({ ...places, [branch.id]: event.target.value })}
              >
                {warehouse ? null : <NativeSelectOption value="">Elige uno</NativeSelectOption>}
                {warehouses.map(({ id, name }) => (
                  <NativeSelectOption key={id} value={id}>
                    {name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <div className="grid content-start gap-1.5">
              <TextField
                name="reason"
                label="Motivo"
                placeholder="Se rompieron al descargar"
                maxLength={500}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                aria-invalid={showErrors && !reason.trim() ? true : undefined}
                aria-describedby={showErrors && !reason.trim() ? "reason-error" : undefined}
              />
              {showErrors && !reason.trim() ? (
                <p id="reason-error" role="alert" className="text-destructive text-xs">
                  Escribe por qué cambia el stock.
                </p>
              ) : null}
            </div>
          </div>
        </Section>
        <Section title="Productos">
          <Field
            label="Agregar producto"
            htmlFor={`${id}-search`}
            error={nothing ? "Agrega al menos un producto." : undefined}
            hint="Con un lector de códigos, cada lectura suma 1."
          >
            <ProductSearch
              id={`${id}-search`}
              ref={search}
              onPick={add}
              onBusy={setSearching}
              aria-invalid={nothing || undefined}
              aria-describedby={nothing ? `${id}-search-error` : undefined}
            />
          </Field>
          {full ? (
            <p className="mt-3 text-sm text-warning">Un ajuste tiene como máximo {MAX_LINES} productos.</p>
          ) : null}
          {lines.length === 0 ? null : (
            <ul aria-label="Productos del ajuste" className="mt-4 divide-y border-y">
              {lines.map((line, index) => {
                const balance = balances[index]?.data;
                return (
                  <Line
                    key={line.product.id}
                    line={line}
                    quantityId={quantityId(line.product.id)}
                    stock={balance && warehouse && stockIn(balance, warehouse.id)}
                    error={showErrors ? checkQuantity(line.quantity) : null}
                    onChange={(changes) => set(line.product.id, changes)}
                    onRemove={() => {
                      change((current) => current.filter(({ product }) => product.id !== line.product.id));
                      search.current?.focus();
                    }}
                    onDone={() => search.current?.focus()}
                  />
                );
              })}
            </ul>
          )}
        </Section>
        <FormError error={save.error} />
        <div className="flex flex-wrap items-center justify-end gap-3">
          <Button
            type="button"
            variant="outline"
            size="lg"
            onClick={() => guard.ask(() => router.push(ADJUSTMENTS_PATH))}
          >
            Cancelar
          </Button>
          <SaveButton pending={saving} disabled={searching}>
            Guardar ajuste
          </SaveButton>
        </div>
      </fieldset>
    </form>
  );
}

function Line({
  line,
  quantityId,
  stock,
  error,
  onChange,
  onRemove,
  onDone,
}: {
  line: AdjustmentLine;
  quantityId: string;
  /** Undefined while it loads, or if it could not be read: it only informs. */
  stock: string | undefined;
  error: string | null;
  onChange: (changes: Partial<AdjustmentLine>) => void;
  onRemove: () => void;
  onDone: () => void;
}) {
  const { product, direction, quantity } = line;
  const after = stockAfter(line, stock);
  const enter = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    // On to the next product, without the mouse.
    event.preventDefault();
    onDone();
  };
  return (
    <li
      aria-label={product.name}
      className="grid grid-cols-[7rem_minmax(0,1fr)_2.75rem] items-start gap-3 py-3 md:grid-cols-[minmax(0,1fr)_7rem_8rem_2.75rem]"
    >
      <div className="col-span-3 min-w-0 md:col-span-1">
        <p className="font-medium text-sm">{product.name}</p>
        <p className="mt-0.5 text-muted-foreground text-xs tabular-nums">
          {[product.code, product.unit, stock === undefined ? null : `Hay ${formatQuantity(stock)}`]
            .filter(Boolean)
            .join(" · ")}
          {after === null ? null : (
            <span className={cn("block", isNegative(after) ? "text-warning" : "text-foreground")}>
              Quedará en {formatQuantity(after)}
            </span>
          )}
        </p>
      </div>
      <NativeSelect
        aria-label={`${product.name}: sale o entra`}
        className="h-11 w-full lg:h-9"
        value={direction}
        onChange={(event) => onChange({ direction: event.target.value as Direction })}
      >
        {Object.entries(DIRECTIONS).map(([value, label]) => (
          <NativeSelectOption key={value} value={value}>
            {label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <div className="grid gap-1">
        <AmountInput
          id={quantityId}
          kind="quantity"
          aria-label={`${product.name}: cantidad`}
          className="h-11 lg:h-9"
          value={quantity}
          onChange={(quantity) => onChange({ quantity })}
          onKeyDown={enter}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${quantityId}-error` : undefined}
        />
        {error ? (
          <p id={`${quantityId}-error`} className="text-destructive text-xs">
            {error}
          </p>
        ) : null}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-lg"
        className="size-11 text-muted-foreground lg:size-9"
        aria-label={`Quitar ${product.name}`}
        onClick={onRemove}
      >
        <Trash2Icon />
      </Button>
    </li>
  );
}
