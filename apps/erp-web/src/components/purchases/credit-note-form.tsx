"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { CountedProducts } from "@ticketya/erp-api/schemas/fields";
import type { Purchase, SupplierCreditNoteRequest } from "@ticketya/erp-api/schemas/purchases";
import { toLimaDateString } from "@ticketya/shared";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { BackLink, EmptyState, ErrorState, PageHeader } from "@/components/common";
import { AmountInput } from "@/components/form/amount-input";
import { DateInput } from "@/components/form/date-input";
import { Field, FormError, SaveButton, Section } from "@/components/form/fields";
import { moveWithKeys } from "@/components/form/form-keys";
import { useLeaveGuard } from "@/components/form/leave-guard";
import {
  CountedProductsDialog,
  countedProductsOf,
  useFocusAfterFailure,
} from "@/components/inventory/counted-products";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/amounts";
import { apiErrorStatus, InputError, parseResponse } from "@/lib/api";
import { formatPurchase } from "@/lib/purchases";
import { formatQuantity } from "@/lib/stock";
import {
  checkNote,
  EMPTY_NOTE,
  type NoteValues,
  noteTotals,
  remainingOf,
  returnable,
} from "@/lib/supplier-credit-note";
import { CONTROL, DATE, Text, TotalField } from "./controls";
import { useAfterPurchaseChange } from "./purchase-changes";
import { canBuy, canBuyIn } from "./purchase-list";

/** Goods of a purchase that go back to the supplier, copied from its credit note. */
export function NewSupplierCreditNote({ id }: { id: string }) {
  const { api, session } = useWorkspace();
  const allowed = canBuy(session.roles);
  const query = useQuery({
    queryKey: ["purchase-to-return", id.toLowerCase()],
    queryFn: async () => (await parseResponse(api.purchases[":id"].$get({ param: { id } }))).purchase,
    enabled: allowed,
    // Always the latest when it opens, and never replaced while typing.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return (
    <>
      <BackLink href={`/purchases/${id}`}>Volver a la compra</BackLink>
      <PageHeader
        title="Nota de crédito del proveedor"
        description={
          query.data
            ? `${formatPurchase(query.data)} · ${query.data.supplier?.name ?? "Sin proveedor"}`
            : "Lo que devuelves de una compra."
        }
      />
      {content()}
    </>
  );

  function content() {
    if (!allowed) {
      return <EmptyState title="No puedes registrar notas" description="Pídeselo al dueño o a alguien de almacén." />;
    }
    if ([400, 404].includes(apiErrorStatus(query.error) ?? 0)) {
      return <EmptyState title="No encontramos esta compra" description="Puede que el enlace esté incompleto." />;
    }
    if (!query.data) {
      if (query.isError) return <ErrorState error={query.error} onRetry={query.refetch} />;
      return (
        <div role="status" aria-label="Cargando">
          <Skeleton className="h-96 w-full" />
        </div>
      );
    }
    if (!canBuyIn(session, query.data.branchId)) {
      return <EmptyState title="No puedes registrar notas aquí" description="En su sucursal solo puedes consultar." />;
    }
    if (returnable(query.data).length === 0) {
      return (
        <EmptyState
          title="No hay nada que devolver"
          description="Solo se devuelve lo que queda de una compra registrada."
        />
      );
    }
    return <NoteForm purchase={query.data} />;
  }
}

function NoteForm({ purchase }: { purchase: Purchase }) {
  const { api } = useWorkspace();
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const changes = useAfterPurchaseChange(purchase.id);
  // The same for every attempt: after a lost answer, the note may be registered.
  const [key] = useState(() => crypto.randomUUID());
  const [values, setValues] = useState(EMPTY_NOTE);
  const [changed, setChanged] = useState(false);
  // Nothing is marked as wrong before the first attempt. Each one looks for what is.
  const [attempt, setAttempt] = useState(0);
  const [asking, setAsking] = useState<{ request: SupplierCreditNoteRequest; counted: CountedProducts } | null>(null);
  const { currency } = purchase;
  const lines = returnable(purchase);
  const check = () => checkNote(purchase, values, toLimaDateString(new Date()));
  const errors = attempt ? check().errors : {};
  const { calculated, total } = noteTotals(purchase, values);

  const save = useMutation({
    mutationFn: async (json: SupplierCreditNoteRequest) => {
      try {
        return await parseResponse(
          api.purchases[":id"]["credit-notes"].$post(
            { param: { id: purchase.id }, json },
            { headers: { "Idempotency-Key": key } },
          ),
        );
      } catch (error) {
        // An earlier attempt was saved, its answer was lost, and something changed since.
        if (apiErrorStatus(error) !== 422) throw error;
        throw new InputError("Esta nota ya se guardó con lo que escribiste antes. Mírala en la compra.");
      }
    },
    // Also after an error: it may be saved, with only the answer lost.
    onSettled: changes.forget,
  });
  const saving = save.isPending || save.isSuccess;
  const guard = useLeaveGuard(changed && !save.isSuccess);

  function set(next: Partial<NoteValues>) {
    setValues((current) => ({ ...current, ...next }));
    setChanged(true);
    if (save.isError) save.reset();
  }
  function submit() {
    if (saving) return;
    setAttempt((count) => count + 1);
    save.reset();
    const { request } = check();
    if (request) send(request);
  }
  function send(request: SupplierCreditNoteRequest) {
    save.mutate(request, {
      onSuccess: (answer) => {
        changes.show(answer);
        router.replace(`/purchases/${purchase.id}`);
      },
      onError: (error) => {
        const counted = countedProductsOf(error);
        if (counted) {
          // The day they are asked about: answered after midnight, an empty one would be another, without that count.
          const returnedDate = request.returnedDate ?? toLimaDateString(new Date());
          return setAsking({ request: { ...request, returnedDate }, counted });
        }
        // Without an answer the question stays open: sending the same again never registers it twice.
        if ((apiErrorStatus(error) ?? 500) < 500) setAsking(null);
      },
    });
  }
  // The first one that is wrong, once it is marked.
  useEffect(() => {
    if (attempt) form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [attempt]);
  useFocusAfterFailure(save.error, { form, button: "[type=submit]", asking: asking !== null });

  const control = (name: string) => ({
    id: name,
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? `${name}-error` : undefined,
  });
  const field = (name: string, label: string, hint?: string) => ({ label, htmlFor: name, hint, error: errors[name] });
  const setQuantity = (id: string, quantity: string) => set({ quantities: { ...values.quantities, [id]: quantity } });

  return (
    <>
      <form
        ref={form}
        noValidate
        onKeyDown={moveWithKeys}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <fieldset disabled={saving} className="grid min-w-0 gap-4">
          <Section title="Documento" description="Copia los datos de la nota que te dio tu proveedor.">
            <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
              <Field {...field("series", "Serie")}>
                <Text {...control("series")} autoFocus value={values.series} onText={(series) => set({ series })} />
              </Field>
              <Field {...field("number", "Número")}>
                <Text {...control("number")} value={values.number} onText={(number) => set({ number })} />
              </Field>
              <Field {...field("issueDate", "Fecha de emisión")}>
                <DateInput
                  {...control("issueDate")}
                  className={DATE}
                  value={values.issueDate}
                  onChange={(issueDate) => set({ issueDate })}
                />
              </Field>
              <Field {...field("returnedDate", "Fecha de salida", "Hoy, si la dejas vacía.")}>
                <DateInput
                  {...control("returnedDate")}
                  className={DATE}
                  value={values.returnedDate}
                  onChange={(returnedDate) => set({ returnedDate })}
                />
              </Field>
            </div>
          </Section>

          <Section
            title="Productos que devuelves"
            description="Deja vacío lo que te quedas."
            actions={
              <Button
                type="button"
                variant="outline"
                size="lg"
                className={CONTROL}
                onClick={() =>
                  set({ quantities: Object.fromEntries(lines.map((line) => [line.id, remainingOf(line)])) })
                }
              >
                Devolver todo
              </Button>
            }
          >
            <ul className="grid gap-3">
              {lines.map((line, index) => {
                const name = `${line.id}.quantity`;
                // With nothing typed at all, the first one is where to start.
                const error = errors[name] ?? (index === 0 ? errors.lines : undefined);
                return (
                  <li key={line.id} className="grid grid-cols-[minmax(0,1fr)_9rem] items-start gap-4 border-b pb-3">
                    <div className="text-sm">
                      <p className="wrap-anywhere font-medium">{line.productName}</p>
                      <p className="text-muted-foreground tabular-nums">
                        {line.productCode} · Quedan {formatQuantity(remainingOf(line))} de{" "}
                        {formatQuantity(line.quantity)} {line.unitName}
                      </p>
                    </div>
                    <Field label="Cantidad" htmlFor={name} error={error}>
                      <AmountInput
                        id={name}
                        aria-label={`Cantidad de ${line.productName}`}
                        aria-invalid={error ? true : undefined}
                        aria-describedby={error && `${name}-error`}
                        kind="quantity"
                        className={CONTROL}
                        value={values.quantities[line.id] ?? ""}
                        onChange={(quantity) => setQuantity(line.id, quantity)}
                      />
                    </Field>
                  </li>
                );
              })}
            </ul>
          </Section>

          <Section title="Totales" description="Compáralos con los de la nota antes de registrar.">
            <div className="ml-auto grid max-w-sm gap-2 text-sm">
              <TotalField label="Valor sin IGV" name="base" error={errors.base}>
                <AmountInput
                  {...control("base")}
                  currency={currency}
                  placeholder={calculated.base}
                  className={CONTROL}
                  value={values.base}
                  onChange={(base) => set({ base })}
                />
              </TotalField>
              <TotalField
                label="IGV"
                name="igv"
                error={errors.igv}
                hint="Cámbialos solo si la nota dice otros por unos céntimos."
              >
                <AmountInput
                  {...control("igv")}
                  currency={currency}
                  placeholder={calculated.igv}
                  className={CONTROL}
                  value={values.igv}
                  onChange={(igv) => set({ igv })}
                />
              </TotalField>
              <div className="flex justify-between gap-4 border-t pt-2 font-semibold text-base">
                <span>Total</span>
                <output aria-label="Total" className="tabular-nums">
                  {formatMoney(total, currency)}
                </output>
              </div>
            </div>
          </Section>

          {asking ? null : <FormError error={save.error} />}
          <div className="flex flex-wrap items-center gap-3">
            <SaveButton pending={saving}>Registrar nota de crédito</SaveButton>
            <p className="text-muted-foreground text-sm">
              Al registrarla salen los productos del stock y baja lo que debes.
            </p>
          </div>
        </fieldset>
        {guard.dialog}
      </form>
      {asking ? (
        <CountedProductsDialog
          counted={asking.counted}
          question="¿Ya habían salido cuando los contaron?"
          yes="Sí, ya había salido"
          pending={saving}
          error={countedProductsOf(save.error) ? null : save.error}
          submitLabel="Registrar"
          onClose={() => {
            setAsking(null);
            save.reset();
          }}
          onAnswer={(answer) => send({ ...asking.request, ...answer })}
        />
      ) : null}
    </>
  );
}
