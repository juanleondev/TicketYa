"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CREDIT_NOTE_REASONS,
  type CreditableResponse,
  type CreditNoteReason,
  type IssueCreditNoteRequest,
  type SalesDocument,
} from "@ticketya/erp-api/schemas/sales-documents";
import { Loader2Icon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { BackLink, EmptyState, ErrorState, PageHeader } from "@/components/common";
import { AmountInput } from "@/components/form/amount-input";
import { Field, FormDialog, FormError, Section } from "@/components/form/fields";
import { moveWithKeys } from "@/components/form/form-keys";
import { useLeaveGuard } from "@/components/form/leave-guard";
import { placesQuery } from "@/components/inventory/places";
import { useWorkspace } from "@/components/shell/workspace";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney, formatQuantity } from "@/lib/amounts";
import { apiErrorMessage, apiErrorStatus, parseResponse, provesNotSaved } from "@/lib/api";
import {
  asksAboutGoods,
  type CreditNoteEffect,
  type CreditNoteValues,
  checkCreditNote,
  creditableLines,
  creditNoteEffect,
  EMPTY_CREDIT_NOTE,
  reasonsFor,
} from "@/lib/credit-note";
import { documentNumber } from "@/lib/document-status";
import { ALL_DOCUMENT_TYPES } from "@/lib/sales-document";
import { useSaveKey } from "@/lib/save-key";
import { cn } from "@/lib/utils";
import { canCredit, refreshCredited } from "./credit-notes";

const HINTS: Record<CreditNoteReason, string> = {
  "01": "La venta no va. Acredita todo.",
  "05": "Rebajas el importe de algunos productos.",
  "06": "Te devuelven todo.",
  "07": "Te devuelven una parte.",
  "09": "Se cobró de más.",
};

/** Credits a factura or a boleta that SUNAT accepted. */
export function NewCreditNote({ id }: { id: string }) {
  const { api, session } = useWorkspace();
  const allowed = canCredit(session.roles);
  const isId = z.uuid().safeParse(id).success;
  const query = useQuery({
    queryKey: ["creditable", id.toLowerCase()],
    queryFn: async () => {
      const param = { id };
      const [creditable, { document }] = await Promise.all([
        parseResponse(api["sales-documents"][":id"].creditable.$get({ param })),
        parseResponse(api["sales-documents"][":id"].$get({ param })),
      ]);
      return { creditable, document };
    },
    enabled: allowed && isId,
    // Always as it is now.
    staleTime: 0,
    gcTime: 0,
  });
  const document = query.data?.document;
  return (
    <>
      <BackLink href={`/sales/${id}`}>Volver al comprobante</BackLink>
      <PageHeader
        title="Nota de crédito"
        description={
          document
            ? `De la ${ALL_DOCUMENT_TYPES[document.type].toLowerCase()} ${documentNumber(document)} · ${document.customer?.name ?? "Sin datos del cliente"}`
            : "Para devoluciones y descuentos de una venta."
        }
      />
      {content()}
    </>
  );

  function content() {
    if (!allowed) return <EmptyState title="Solo el dueño emite notas de crédito" description="Pídeselo." />;
    const status = apiErrorStatus(query.error);
    if (!isId || status === 404) {
      return <EmptyState title="No encontramos este comprobante" description="Puede que el enlace esté incompleto." />;
    }
    if (!query.data) {
      // Its state does not allow it, and the API says why.
      if (status === 409)
        return <EmptyState title="No se puede acreditar" description={apiErrorMessage(query.error)} />;
      if (query.isError) return <ErrorState error={query.error} onRetry={query.refetch} />;
      return <Skeleton className="h-96 w-full" role="status" aria-label="Cargando" />;
    }
    return <CreditNoteForm {...query.data} onRefused={() => void query.refetch()} />;
  }
}

function CreditNoteForm({
  document,
  creditable,
  onRefused,
}: {
  document: SalesDocument;
  creditable: CreditableResponse;
  /** What is left may be other. */
  onRefused: () => void;
}) {
  const { api } = useWorkspace();
  const router = useRouter();
  const client = useQueryClient();
  const form = useRef<HTMLFormElement>(null);
  const saveKey = useSaveKey();
  const [written, setValues] = useState(EMPTY_CREDIT_NOTE);
  // Nothing is marked as wrong before the first attempt. Each one looks for what is.
  const [attempts, setAttempts] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  /** It got no answer: it may have been issued, and only the same request can tell. */
  const [unconfirmed, setUnconfirmed] = useState<{ json: IssueCreditNoteRequest; total: string } | null>(null);

  const { currency } = document;
  const lines = creditableLines(document, creditable);
  const reasons = reasonsFor(document, creditable);
  // After another note, the document can no longer be credited whole.
  const values = reasons.some((code) => code === written.reasonCode)
    ? written
    : { ...written, reasonCode: "" as const };
  const checked = checkCreditNote(values, lines, currency);
  const errors = attempts > 0 ? checked.errors : {};
  const effect = creditNoteEffect(values, lines, document, creditable);
  const credits = values.reasonCode && CREDIT_NOTE_REASONS[values.reasonCode].credits;

  const issue = useMutation({
    mutationFn: async ({ again, ...sent }: { json: IssueCreditNoteRequest; total: string; again: boolean }) => {
      const { json } = sent;
      let notSaved = false;
      try {
        const response = await api["sales-documents"][":id"]["credit-notes"].$post(
          { param: { id: document.id }, json },
          { ...saveKey(json), init: { signal: AbortSignal.timeout(30_000) } },
        );
        notSaved = provesNotSaved(response, again);
        return (await parseResponse(response)).document;
      } catch (error) {
        setUnconfirmed(notSaved ? null : sent);
        if (notSaved) onRefused();
        throw error;
      }
    },
    onSuccess: (note) => {
      refreshCredited(client);
      router.replace(`/sales/${note.id}`);
    },
  });
  const sending = issue.isPending || issue.isSuccess;
  const guard = useLeaveGuard(written !== EMPTY_CREDIT_NOTE && !issue.isSuccess);
  // Something else was credited meanwhile, and this one no longer fits.
  if (reviewing && !checked.request && !sending) setReviewing(false);

  // The first one that is wrong, once it is marked.
  useEffect(() => {
    if (attempts > 0) form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [attempts]);

  if (unconfirmed) {
    return (
      <>
        <Unconfirmed
          // As it was sent: what is left may already count it.
          total={formatMoney(unconfirmed.total, currency)}
          documentId={document.id}
          sending={sending}
          error={issue.error}
          onRetry={() => issue.mutate({ ...unconfirmed, again: true })}
        />
        {guard.dialog}
      </>
    );
  }
  if (lines.length === 0 || reasons.length === 0) {
    return (
      <>
        <EmptyState title="No queda nada por acreditar" description="Sus notas de crédito ya suman el total." />
        {guard.dialog}
      </>
    );
  }

  function set(changes: Partial<CreditNoteValues>) {
    setValues((current) => ({ ...current, ...changes }));
    if (issue.isError) issue.reset();
  }
  const typed = credits === "amount" ? "amounts" : "quantities";
  const linesError = errors.lines;
  return (
    <>
      <form
        ref={form}
        noValidate
        onKeyDown={moveWithKeys}
        onSubmit={(event) => {
          event.preventDefault();
          setAttempts((count) => count + 1);
          if (checked.request) setReviewing(true);
        }}
        className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]"
      >
        <fieldset disabled={sending} className="grid min-w-0 gap-4">
          {creditable.untouched ? null : (
            <p className="rounded-lg bg-warning/15 px-3 py-2 text-sm text-warning">
              Este comprobante ya tiene notas de crédito. Aquí ves solo lo que queda.
            </p>
          )}
          <Section title="Motivo">
            <Options
              name="reasonCode"
              legend="Motivo"
              hideLegend
              value={values.reasonCode}
              error={errors.reasonCode}
              options={reasons.map((code) => ({
                value: code,
                label: CREDIT_NOTE_REASONS[code].name,
                hint: HINTS[code],
              }))}
              onChange={(reasonCode) => set({ reasonCode })}
            />
          </Section>
          {credits ? (
            <Section
              title={credits === "amount" ? "Cuánto descuentas" : "Qué te devuelven"}
              description={
                credits === "all"
                  ? "Se acredita todo el comprobante."
                  : credits === "amount"
                    ? "Escribe el descuento con IGV. Deja vacío lo que no cambia."
                    : "Deja vacío lo que el cliente se queda."
              }
            >
              <ul className="grid gap-3">
                {lines.map((line, index) => {
                  const name = `line-${line.position}`;
                  // With nothing typed at all, the first one is where to start.
                  const error = errors[name] ?? (index === 0 ? linesError : undefined);
                  return (
                    <li
                      key={line.position}
                      className="grid grid-cols-[minmax(0,1fr)_9rem] items-start gap-4 border-b pb-3 last:border-0 last:pb-0"
                    >
                      <div className="text-sm">
                        <p className="wrap-anywhere font-medium">{line.description}</p>
                        <p className="text-muted-foreground tabular-nums">
                          {credits === "all" ? "" : "Quedan "}
                          {formatQuantity(line.quantity)} {line.unitName} · {formatMoney(line.total, currency)}
                        </p>
                      </div>
                      {credits === "all" ? null : (
                        <Field label={credits === "amount" ? "Descuento" : "Cantidad"} htmlFor={name} error={error}>
                          <AmountInput
                            // Units must not become an amount.
                            key={typed}
                            id={name}
                            aria-label={`${credits === "amount" ? "Descuento" : "Cantidad"} de ${line.description}`}
                            aria-invalid={error ? true : undefined}
                            aria-describedby={error && `${name}-error`}
                            kind={credits === "amount" ? "amount" : "quantity"}
                            currency={currency}
                            className="h-11 lg:h-9"
                            value={values[typed][line.position] ?? ""}
                            onChange={(text) => set({ [typed]: { ...values[typed], [line.position]: text } })}
                          />
                        </Field>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Section>
          ) : null}
          {credits ? (
            <Section title="Detalles">
              <div className="grid gap-4">
                {asksAboutGoods(values, lines, currency) ? (
                  <Options
                    name="returnsGoods"
                    legend="¿Los productos vuelven al almacén?"
                    value={values.returnsGoods}
                    error={errors.returnsGoods}
                    options={[
                      { value: "yes", label: "Sí, vuelven", hint: "Se suman al stock." },
                      { value: "no", label: "No vuelven", hint: "El stock no cambia." },
                    ]}
                    onChange={(returnsGoods) => set({ returnsGoods })}
                  />
                ) : null}
                <Field
                  label="Explicación (opcional)"
                  htmlFor="reason"
                  hint="La lee tu cliente. Si la dejas vacía, va el motivo."
                  error={errors.reason}
                >
                  <Input
                    id="reason"
                    autoComplete="off"
                    className="h-11 lg:h-9"
                    aria-invalid={errors.reason ? true : undefined}
                    aria-describedby={errors.reason ? "reason-error" : undefined}
                    value={values.reason}
                    onChange={(event) => set({ reason: event.target.value })}
                  />
                </Field>
              </div>
            </Section>
          ) : null}
        </fieldset>
        <aside
          aria-label="Qué va a cambiar"
          className="grid gap-4 rounded-xl border bg-card p-4 shadow-sm xl:sticky xl:top-20"
        >
          <Effect effect={effect} document={document} />
          {reviewing ? null : <FormError error={issue.error} />}
          {attempts > 0 && !checked.request ? (
            <p role="alert" className="text-destructive text-sm">
              Revisa lo que está marcado en rojo.
            </p>
          ) : null}
          <Button type="submit" size="lg" className="h-11" disabled={sending}>
            {sending ? "Emitiendo…" : "Revisar y emitir"}
          </Button>
          <p className="text-muted-foreground text-xs">Todavía no se emite: primero verás un resumen.</p>
        </aside>
        {guard.dialog}
      </form>
      {reviewing && checked.request ? (
        <FormDialog
          title="¿Emitir esta nota de crédito?"
          description="Una vez emitida no se puede editar, borrar ni anular."
          submitLabel="Emitir nota de crédito"
          pending={sending}
          error={issue.error}
          onClose={() => setReviewing(false)}
          onSubmit={() => checked.request && issue.mutate({ json: checked.request, total: effect.total, again: false })}
        >
          <dl className="grid gap-1.5 text-sm">
            <Row label="Comprobante">{documentNumber(document)}</Row>
            <Row label="Cliente">{document.customer?.name ?? "Sin datos del cliente"}</Row>
            <Row label="Motivo">{CREDIT_NOTE_REASONS[checked.request.reasonCode].name}</Row>
            {asksAboutGoods(values, lines, currency) ? (
              <Row label="Productos">{checked.request.returnsGoods ? "Vuelven al almacén" : "No vuelven"}</Row>
            ) : null}
          </dl>
          <Effect effect={effect} document={document} />
        </FormDialog>
      ) : null}
    </>
  );
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4">
    <dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className="wrap-anywhere min-w-0 text-right tabular-nums">{children}</dd>
  </div>
);

/** The stock and the debt as they will be. */
function Effect({ effect, document }: { effect: CreditNoteEffect; document: SalesDocument }) {
  const { api } = useWorkspace();
  const places = useQuery(placesQuery(api));
  const money = (amount: string) => formatMoney(amount, document.currency);
  const { stock, owed, owes, toReturn, total } = effect;
  return (
    <div className="grid gap-3 text-sm">
      <dl className="flex items-baseline justify-between gap-4">
        <dt className="font-medium">Total de la nota</dt>
        <dd className="font-semibold text-2xl text-primary tabular-nums">{money(total)}</dd>
      </dl>
      {Number(total) > 0 ? (
        <div className="grid gap-3 border-t pt-3">
          <p className="text-muted-foreground">Cuando SUNAT la acepte:</p>
          <dl className="grid gap-1.5">
            {Number(owed) > 0 ? (
              <Row label="El cliente te debe">
                {money(owed)} → <span className="font-medium">{money(owes)}</span>
              </Row>
            ) : null}
            {Number(toReturn) > 0 ? (
              <Row label="Por devolver al cliente">
                <span className="font-medium">{money(toReturn)}</span>
              </Row>
            ) : null}
          </dl>
          {stock.length > 0 ? (
            <ul aria-label="Stock" className="grid gap-1.5">
              {stock.map(({ key, description, warehouseId, before, after }) => (
                <li key={key} className="flex items-baseline justify-between gap-4">
                  <span className="wrap-anywhere min-w-0">
                    {description}
                    <span className="block text-muted-foreground">
                      {places.data?.warehouses.find(({ id }) => id === warehouseId)?.name ?? "Almacén"}
                    </span>
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {formatQuantity(before)} → <span className="font-medium">{formatQuantity(after)}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p>{effect.undecided ? "El stock depende de si los productos vuelven." : "El stock no cambia."}</p>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** One of a few answers, none chosen beforehand. */
function Options<Value extends string>({
  name,
  legend,
  hideLegend = false,
  value,
  error,
  options,
  onChange,
}: {
  name: string;
  legend: string;
  hideLegend?: boolean;
  value: Value | "";
  error?: string;
  options: readonly { value: Value; label: string; hint: string }[];
  onChange: (value: Value) => void;
}) {
  return (
    <fieldset aria-describedby={error && `${name}-error`}>
      <legend className={hideLegend ? "sr-only" : "mb-1.5 font-medium text-sm"}>{legend}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((option) => (
          <label
            key={option.value}
            className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm has-checked:border-primary has-checked:bg-primary/5"
          >
            <input
              type="radio"
              name={name}
              className="mt-0.5 size-4 accent-primary"
              aria-invalid={error ? true : undefined}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
            />
            <span>
              <span className="font-medium">{option.label}</span>
              <span className="block text-muted-foreground">{option.hint}</span>
            </span>
          </label>
        ))}
      </div>
      {error ? (
        <p id={`${name}-error`} role="alert" className="mt-1.5 text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

function Unconfirmed({
  total,
  documentId,
  sending,
  error,
  onRetry,
}: {
  total: string;
  documentId: string;
  sending: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  return (
    <section aria-label="Nota sin confirmar" className="max-w-xl rounded-xl border bg-card p-6 shadow-sm">
      <TriangleAlertIcon className="size-10 text-warning" aria-hidden />
      <h2 className="mt-3 font-semibold text-xl">No sabemos si la nota se emitió</h2>
      <p className="mt-1 text-sm">
        Es por <span className="font-medium tabular-nums">{total}</span> y no llegó la respuesta.
      </p>
      <p className="mt-2 text-muted-foreground text-sm">
        Al reintentar te mostramos la que ya se emitió o, si no llegó, la emitimos ahora. Nunca saldrán dos.
      </p>
      <div className="mt-4 empty:hidden">{sending ? null : <FormError error={error} />}</div>
      <div className="mt-6 flex flex-wrap gap-2">
        <Button size="lg" className="h-11" onClick={onRetry} disabled={sending}>
          {sending ? <Loader2Icon className="animate-spin" aria-hidden /> : null}
          Reintentar
        </Button>
        <Link
          href={`/sales/${documentId}`}
          className={cn(buttonVariants({ variant: "outline", size: "lg", className: "h-11" }))}
        >
          Ver el comprobante
        </Link>
      </div>
    </section>
  );
}
