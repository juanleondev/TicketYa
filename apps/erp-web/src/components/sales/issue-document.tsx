"use client";

import { useQuery } from "@tanstack/react-query";
import { toLimaDateString } from "@ticketya/shared";
import Link from "next/link";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { EmptyState, ErrorState, PageHeader } from "@/components/common";
import { Field, FormDialog, FormError, Section } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { type Currency, formatMoney } from "@/lib/amounts";
import { apiErrorMessage, parseResponse } from "@/lib/api";
import { CURRENCIES } from "@/lib/parties";
import {
  type CheckedDraft,
  canIssue,
  changeCurrency,
  checkDraft,
  DOCUMENT_TYPES,
  type Draft,
} from "@/lib/sales-document";
import { Choice } from "./choice";
import { CustomerPicker } from "./customer-picker";
import { DocumentLines } from "./document-lines";
import { IssuedDocument } from "./issued-document";
import { PaymentForm } from "./payment-form";
import { UnconfirmedDocument } from "./unconfirmed-document";
import { type Filled, useIssuing } from "./use-issuing";

/** Issues a factura or a boleta for a sale that did not go through a register. */
export function IssueDocument() {
  const issuing = useIssuing();
  const { branches, selectBranch } = useWorkspace();
  // In the branch of the closed one, where its goods came back. Here and not in the list, whose address would change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on arriving: later the user chooses.
  useEffect(() => {
    const own = branches.find(({ id }) => id === issuing.openIn);
    if (own) selectBranch(own);
    issuing.opened();
  }, []);
  return (
    <>
      <PageHeader
        title="Emitir comprobante"
        description="Para ventas que no pasan por la caja."
        actions={
          <Link href="/sales" className={buttonVariants({ variant: "outline", size: "lg" })}>
            Volver a Ventas
          </Link>
        }
      />
      <Content issuing={issuing} />
    </>
  );
}

function Content({ issuing }: { issuing: ReturnType<typeof useIssuing> }) {
  const { company, session, readOnly, branch } = useWorkspace();
  // What already happened comes first, whatever the user may do now.
  if (issuing.issued)
    return <IssuedDocument {...issuing.issued} onSeen={issuing.markSeen} onAnother={issuing.startAnother} />;
  if (issuing.unconfirmed) {
    return (
      <UnconfirmedDocument
        // Another one starts again: giving up the first must not give up the next.
        key={issuing.unconfirmed.key}
        document={issuing.unconfirmed}
        sending={issuing.sending !== null}
        error={issuing.refusal}
        onRetry={issuing.retry}
        onGiveUp={issuing.giveUp}
      />
    );
  }
  if (!company) {
    return (
      <EmptyState
        title="Primero registra tu empresa"
        description="Sus datos van en cada comprobante."
        action={
          <Link href="/settings/company" className={buttonVariants({ variant: "outline", size: "lg" })}>
            Ir a Empresa
          </Link>
        }
      />
    );
  }
  if (!canIssue(session.roles)) {
    return <EmptyState title="Tu rol no emite comprobantes" description="Pídele el rol de ventas al dueño." />;
  }
  if (readOnly || !branch) return <EmptyState title="No puedes emitir aquí" description={readOnly ?? undefined} />;
  return <DraftForm issuing={issuing} branch={branch} />;
}

function DraftForm({
  issuing: { draft: written, origin, setDraft, sending, refusal, issue },
  branch,
}: {
  issuing: ReturnType<typeof useIssuing>;
  branch: { id: string; name: string };
}) {
  const { api } = useWorkspace();
  const today = toLimaDateString(new Date());
  const form = useRef<HTMLDivElement>(null);
  // As it is now: it may have been corrected in Clientes since it was chosen.
  const customerId = written.customer?.id ?? "";
  const customer = useQuery({
    queryKey: ["party", customerId],
    queryFn: async () => (await parseResponse(api.parties[":id"].$get({ param: { id: customerId } }))).party,
    enabled: customerId !== "",
  });
  const draft: Draft = { ...written, customer: written.customer && (customer.data ?? written.customer) };
  // Nothing is marked as wrong before the first attempt. Each one looks for what is.
  const [attempts, setAttempts] = useState(0);
  const [reviewing, setReviewing] = useState(false);

  // With the day, so that a screen left open overnight asks again.
  const igv = useQuery({ queryKey: ["igv-rates", today], queryFn: () => parseResponse(api["igv-rates"].$get()) });
  const dollars = draft.currency === "USD";
  const exchange = useQuery({
    queryKey: ["exchange-rate", today],
    queryFn: () => parseResponse(api["exchange-rates"][":date"].$get({ param: { date: today } })),
    enabled: dollars,
  });

  // The first one that is wrong, once it is marked.
  useEffect(() => {
    if (attempts > 0) form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [attempts]);

  // With the rate at hand, a refresh that fails must not take away what is being written.
  if (!igv.data) {
    return igv.isError ? <ErrorState error={igv.error} onRetry={igv.refetch} /> : <Skeleton className="h-64 w-full" />;
  }
  const percentage = igv.data.current?.percentage;
  if (!percentage || Number(percentage) === 0) {
    return <EmptyState title="Falta la tasa de IGV de hoy" description="El dueño la registra en Empresa." />;
  }
  const checked = checkDraft(draft, { igvPercentage: percentage, today });
  // Gone with what it showed, such as credit that was taken away: it must not come back on its own.
  if (reviewing && !checked.request) setReviewing(false);
  const rate = dollars ? exchange.data : undefined;
  const missingRate = dollars && !rate;

  function review() {
    setAttempts((count) => count + 1);
    if (checked.request && !missingRate) setReviewing(true);
  }
  function confirm() {
    if (!checked.request || !checked.totals) return;
    issue({
      json: { branchId: branch.id, ...checked.request },
      summary: {
        type: draft.type,
        total: checked.totals.total,
        currency: draft.currency,
        branchName: branch.name,
        sentAt: new Date().toISOString(),
      },
    });
  }

  return (
    <div ref={form} className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
      {/* Disabled while it is sent, also after leaving and coming back. */}
      <fieldset disabled={sending !== null} className="grid min-w-0 gap-4">
        {origin ? <Origin origin={origin} branch={branch} currency={draft.currency} /> : null}
        <Section title="Comprobante">
          <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
            <Choice
              legend="Tipo"
              name="document-type"
              options={DOCUMENT_TYPES}
              value={draft.type}
              onChange={(type) => setDraft((current) => ({ ...current, type }))}
            />
            <Field label="Moneda" htmlFor="currency">
              <NativeSelect
                id="currency"
                className="h-11 lg:h-9"
                value={draft.currency}
                onChange={(event) => {
                  const currency = event.target.value as Currency;
                  setDraft((current) => changeCurrency(current, currency));
                }}
              >
                {Object.entries(CURRENCIES).map(([currency, label]) => (
                  <NativeSelectOption key={currency} value={currency}>
                    {label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            {dollars ? <ExchangeRate query={exchange} /> : null}
          </div>
        </Section>
        <Section title="Cliente">
          <CustomerPicker
            customer={draft.customer}
            optional={draft.type === "boleta"}
            error={attempts > 0 ? checked.customerError : undefined}
            onChange={(customer) => setDraft((current) => ({ ...current, customer }))}
          />
        </Section>
        <Section title="Productos" description="Los precios incluyen IGV.">
          <DocumentLines
            draft={draft}
            checked={checked}
            showErrors={attempts > 0}
            branch={branch}
            igvPercentage={percentage}
            rate={dollars ? (rate?.rate.sell ?? null) : "1"}
            onChange={(change) => setDraft((current) => ({ ...current, lines: change(current.lines) }))}
          />
        </Section>
        <Section title="Pago">
          <PaymentForm
            payment={draft.payment}
            checked={checked.payment}
            showErrors={attempts > 0}
            total={checked.totals?.total ?? null}
            currency={draft.currency}
            customer={draft.customer}
            today={today}
            onChange={(changes) => setDraft((current) => ({ ...current, payment: { ...current.payment, ...changes } }))}
          />
        </Section>
      </fieldset>
      <aside aria-label="Resumen" className="grid gap-4 rounded-xl border bg-card p-4 shadow-sm xl:sticky xl:top-20">
        <Totals totals={checked.totals} currency={draft.currency} igvPercentage={percentage} />
        {reviewing ? null : <FormError error={refusal} />}
        {attempts > 0 && draft.lines.length > 0 && !checked.request ? (
          <p role="alert" className="text-destructive text-sm">
            Revisa lo que está marcado en rojo.
          </p>
        ) : null}
        <Button size="lg" className="h-11" onClick={review} disabled={sending !== null || missingRate}>
          {sending ? "Emitiendo…" : "Revisar y emitir"}
        </Button>
        <p className="text-muted-foreground text-xs">Todavía no se emite: primero verás un resumen.</p>
      </aside>
      {reviewing && checked.totals && checked.request ? (
        <ReviewDialog
          draft={draft}
          totals={checked.totals}
          igvPercentage={percentage}
          branchName={branch.name}
          payment={checked.payment.summary}
          notice={rate?.notice ?? null}
          pending={sending !== null}
          error={refusal}
          onConfirm={confirm}
          onClose={() => setReviewing(false)}
        />
      ) : null}
    </div>
  );
}

/** It was not typed here: what to look at before issuing it. */
function Origin({
  origin: { name, branchId, missing, paid },
  branch,
  currency,
}: {
  origin: Filled["origin"];
  currency: Currency;
  branch: { id: string; name: string };
}) {
  const { branches } = useWorkspace();
  const own = branches.find(({ id }) => id === branchId)?.name;
  return (
    <Alert variant={missing.length > 0 ? "destructive" : "default"}>
      <AlertTitle>Tiene los datos de {name}, que cerraste</AlertTitle>
      <AlertDescription>
        <p>Corrige lo que estaba mal y revísalo antes de emitir.</p>
        {branchId === branch.id ? null : (
          <p>
            {own ? `Era de ${own}` : "Era de una sucursal cerrada"}. Si lo emites aquí, los productos saldrán de{" "}
            {branch.name}.
          </p>
        )}
        {paid ? (
          <p>
            El cliente ya pagó {formatMoney(paid, currency)} por {name}, y figura en{" "}
            <Link href="/collections/pending-refunds">Por devolver</Link>. No se lo devuelvas si con eso paga este
            comprobante.
          </p>
        ) : null}
        {missing.length > 0 ? (
          <>
            <p>Esto ya no está activo y no se agregó:</p>
            <ul className="list-disc pl-5">
              {missing.map((item, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two lines can say the same, and they never change.
                <li key={index}>{item}</li>
              ))}
            </ul>
          </>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

type RateQuery = {
  data?: { rate: { sell: string }; notice: string | null };
  isError: boolean;
  error: unknown;
  isFetching: boolean;
  refetch: () => void;
};

function ExchangeRate({ query }: { query: RateQuery }) {
  if (query.data) {
    return (
      <div className="text-sm">
        <p className="tabular-nums">Tipo de cambio: S/ {query.data.rate.sell}</p>
        {query.data.notice ? <p className="mt-1 text-warning">{query.data.notice}</p> : null}
      </div>
    );
  }
  return query.isError ? (
    <div className="flex flex-wrap items-center gap-3">
      <p role="alert" className="text-destructive text-sm">
        {apiErrorMessage(query.error)}
      </p>
      <Button variant="outline" size="lg" className="h-11 lg:h-9" disabled={query.isFetching} onClick={query.refetch}>
        Reintentar
      </Button>
    </div>
  ) : (
    <p className="text-muted-foreground text-sm">Buscando el tipo de cambio…</p>
  );
}

function Totals({
  totals,
  currency,
  igvPercentage,
}: {
  totals: CheckedDraft["totals"];
  currency: Currency;
  igvPercentage: string;
}) {
  const amounts = totals ?? { taxed: "0", exempt: "0", unaffected: "0", igv: "0", total: "0" };
  const row = (label: string, amount: string) => (
    <div className="flex justify-between gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{formatMoney(amount, currency)}</dd>
    </div>
  );
  return (
    <dl className="grid gap-1.5 text-sm">
      {row("Gravado", amounts.taxed)}
      {Number(amounts.exempt) > 0 ? row("Exonerado", amounts.exempt) : null}
      {Number(amounts.unaffected) > 0 ? row("Inafecto", amounts.unaffected) : null}
      {row(`IGV (${Number(igvPercentage)} %)`, amounts.igv)}
      <div className="mt-1 flex items-baseline justify-between gap-4 border-t pt-2">
        <dt className="font-medium">Total</dt>
        <dd className="font-semibold text-2xl text-primary tabular-nums">{formatMoney(amounts.total, currency)}</dd>
      </div>
    </dl>
  );
}

function ReviewDialog({
  draft,
  totals,
  igvPercentage,
  branchName,
  payment,
  notice,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  draft: Draft;
  totals: NonNullable<CheckedDraft["totals"]>;
  igvPercentage: string;
  branchName: string;
  payment: string;
  notice: string | null;
  pending: boolean;
  error: unknown;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const type = DOCUMENT_TYPES[draft.type];
  const lines = draft.lines.length;
  const row = (label: string, value: ReactNode) => (
    <div className="flex justify-between gap-4">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right">{value}</dd>
    </div>
  );
  return (
    <FormDialog
      title={`¿Emitir esta ${type.toLowerCase()}?`}
      description="Una vez emitida no se puede editar ni borrar."
      submitLabel={`Emitir ${type.toLowerCase()}`}
      pending={pending}
      error={error}
      onClose={onClose}
      onSubmit={onConfirm}
    >
      <dl className="grid gap-1.5 text-sm">
        {row("Cliente", draft.customer?.name ?? "Sin datos del cliente")}
        {row("Sucursal", branchName)}
        {row("Productos", lines === 1 ? "1 línea" : `${lines} líneas`)}
        {row("Pago", payment)}
      </dl>
      <Totals totals={totals} currency={draft.currency} igvPercentage={igvPercentage} />
      {notice ? <p className="text-sm text-warning">{notice}</p> : null}
    </FormDialog>
  );
}
