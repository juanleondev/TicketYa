"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { branchScope } from "@ticketya/erp-api/session";
import { toLimaDateString } from "@ticketya/shared";
import { HandCoinsIcon, Loader2Icon } from "lucide-react";
import { useState } from "react";
import { AmountInput } from "@/components/form/amount-input";
import { DateInput } from "@/components/form/date-input";
import { Field, FormDialog, TextField } from "@/components/form/fields";
import { newKey, useSave } from "@/components/form/save-dialog";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { formatMoney } from "@/lib/amounts";
import { apiErrorMessage, apiErrorStatus, InputError, parseResponse } from "@/lib/api";
import {
  COLLECTION_METHODS,
  type CollectionMethod,
  CURRENCY_NAMES,
  checkCollection,
  documentName,
  owedOf,
  type PaymentTyped,
  spreadPayment,
  totalOf,
  unpaidAccounts,
} from "@/lib/collections";
import { formatDate } from "@/lib/dates";
import { fetchAllRows } from "@/lib/list";
import { canIssue } from "@/lib/sales-document";
import { useDebtPlace } from "./collections-notice";

interface Customer {
  id: string;
  name: string;
}
type Accounts = Awaited<ReturnType<ReturnType<typeof useUnpaid>>>;

/** What the customer owes now, by branch and currency. */
function useUnpaid(customerId: string) {
  const { api, session } = useWorkspace();
  const { branchFilter } = useDebtPlace();
  return async () => {
    const [documents, { branches }] = await Promise.all([
      fetchAllRows(
        async (page) => {
          const query = { ...page, ...branchFilter, customerId, unpaid: "true" as const };
          const { documents, total } = await parseResponse(api["sales-documents"].$get({ query }));
          return { rows: documents, total };
        },
        ({ id }) => id,
        {},
      ),
      parseResponse(api.branches.$get({ query: { includeInactive: "true" } })),
    ]);
    const { write } = branchScope(session);
    // Credit notes have no payment.
    const debts = documents.flatMap(({ payment, ...document }) => (payment ? [{ ...document, payment }] : []));
    return unpaidAccounts(debts)
      .filter(({ branchId }) => write === "all" || write.includes(branchId))
      .map((account) => ({ ...account, branchName: branches.find(({ id }) => id === account.branchId)?.name ?? "" }));
  };
}

/**
 * Opens the form with what is owed at that moment. Without debts (`owes`) there is no button, but a form that was
 * open stays: what it could not save must not look saved.
 */
export function RegisterPayment({ customer, owes }: { customer: Customer; owes: boolean }) {
  const { session, readOnly: reason, allBranches } = useWorkspace();
  // The form asks which branch, and only here is the debt of a closed one seen.
  const readOnly = allBranches ? null : reason;
  const client = useQueryClient();
  const unpaid = useMutation({
    mutationFn: useUnpaid(customer.id),
    // Someone else was paid meanwhile: the screen still shows the debt.
    onSuccess: (accounts) => (accounts.length ? undefined : client.invalidateQueries({ queryKey: ["list"] })),
  });
  if (!canIssue(session.roles)) return null;
  const nothing = unpaid.data?.length === 0;
  const notice =
    readOnly ?? (unpaid.error ? apiErrorMessage(unpaid.error) : nothing ? "No debe nada en tus sucursales." : null);
  return (
    <>
      {owes ? (
        <Button
          size="lg"
          className="h-11 lg:h-9"
          disabled={readOnly !== null || unpaid.isPending}
          onClick={() => unpaid.mutate()}
        >
          {unpaid.isPending ? <Loader2Icon className="animate-spin" aria-hidden /> : <HandCoinsIcon />} Registrar cobro
        </Button>
      ) : null}
      {notice && (owes || nothing) ? (
        <p role={readOnly ? undefined : "alert"} className="w-full max-w-xs text-muted-foreground text-xs">
          {notice}
        </p>
      ) : null}
      {unpaid.data && !nothing ? (
        <PaymentDialog customer={customer} accounts={unpaid.data} onClose={unpaid.reset} />
      ) : null}
    </>
  );
}

const errorProps = (id: string, error: string | undefined) => ({
  id,
  "aria-invalid": Boolean(error),
  "aria-describedby": error ? `${id}-error` : undefined,
});

/** `accounts` stays as it was when it opened: after a lost answer, the same can be sent again to get it. */
function PaymentDialog({
  customer,
  accounts,
  onClose,
}: {
  customer: Customer;
  accounts: Accounts;
  onClose: () => void;
}) {
  const { api } = useWorkspace();
  const [today] = useState(() => toLimaDateString(new Date()));
  const [key, setKey] = useState(accounts[0]?.key ?? "");
  const [typed, setTyped] = useState<PaymentTyped>({
    ...{ method: "", reference: "", receivedDate: today, received: "", amounts: {} },
  });
  const change = (values: Partial<PaymentTyped>) => setTyped((current) => ({ ...current, ...values }));
  const [checked, setChecked] = useState(false);
  const account = accounts.find((one) => one.key === key) as Accounts[number];
  const { currency, documents } = account;
  const { errors: found, request } = checkCollection(typed, { customerId: customer.id, currency, documents, today });
  const errors = checked ? found : {};
  // One for the whole form: if an answer was lost, sending it again with a correction must not be another payment.
  const [options] = useState(newKey);
  const save = useSave(async () => {
    setChecked(true);
    if (!request) throw new InputError("Revisa lo que está marcado.");
    try {
      return await parseResponse(api.collections.$post({ json: request }, options));
    } catch (error) {
      if (apiErrorStatus(error) !== 422) throw error;
      throw new InputError("Este cobro ya se registró con lo que escribiste antes. Cierra esta ventana y revísalo.", {
        cause: error,
      });
    }
  }, onClose);
  const several = new Set(accounts.map(({ branchId }) => branchId)).size > 1;

  return (
    <FormDialog title="Registrar cobro" description={customer.name} submitLabel="Registrar cobro" {...save}>
      {accounts.length > 1 ? (
        <Field label="Qué deuda paga" htmlFor="account" hint="Cada cobro es de una sola sucursal y moneda.">
          <NativeSelect
            id="account"
            className="w-full"
            value={key}
            disabled={save.pending}
            onChange={(event) => {
              setKey(event.target.value);
              change({ received: "", amounts: {} });
            }}
          >
            {accounts.map((one) => (
              <option key={one.key} value={one.key}>
                {[several ? one.branchName : null, CURRENCY_NAMES[one.currency]].filter(Boolean).join(", ")}:{" "}
                {formatMoney(owedOf(one.documents), one.currency)}
              </option>
            ))}
          </NativeSelect>
        </Field>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Monto recibido"
          htmlFor="received"
          error={errors.received}
          hint={`Debe ${formatMoney(owedOf(documents), currency)}.`}
        >
          <AmountInput
            {...errorProps("received", errors.received)}
            className="h-11 lg:h-9"
            currency={currency}
            value={typed.received}
            readOnly={save.pending}
            onChange={(received) => change({ received, amounts: spreadPayment(received, documents, currency) })}
          />
        </Field>
        <Field label="Fecha del cobro" htmlFor="receivedDate" error={errors.receivedDate}>
          <DateInput
            {...errorProps("receivedDate", errors.receivedDate)}
            className="w-full"
            value={typed.receivedDate}
            readOnly={save.pending}
            onChange={(receivedDate) => change({ receivedDate })}
          />
        </Field>
        <Field label="Medio de pago" htmlFor="method" error={errors.method}>
          <NativeSelect
            {...errorProps("method", errors.method)}
            className="w-full"
            value={typed.method}
            disabled={save.pending}
            onChange={(event) => change({ method: event.target.value as CollectionMethod })}
          >
            <option value="" disabled>
              Elige uno
            </option>
            {Object.entries(COLLECTION_METHODS).map(([method, name]) => (
              <option key={method} value={method}>
                {name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        {typed.method === "cash" ? null : (
          <TextField
            name="reference"
            label="N.º de operación (opcional)"
            maxLength={100}
            value={typed.reference}
            onChange={(event) => change({ reference: event.target.value })}
          />
        )}
      </div>
      <fieldset className="grid gap-2">
        <legend className="mb-1 font-medium text-sm">Comprobantes que paga</legend>
        <p className="text-muted-foreground text-xs">Empezamos por el que vence primero. Puedes cambiarlo.</p>
        <ul className="grid divide-y rounded-lg border">
          {documents.map((document) => {
            const { id, payment, nextDueDate } = document;
            const error = errors[id];
            return (
              <li key={id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2">
                <label htmlFor={id} className="text-sm">
                  <span className="block font-medium">{documentName(document)}</span>
                  <span className="block text-muted-foreground text-xs tabular-nums">
                    {`Vence el ${formatDate(nextDueDate ?? "")} · Debe ${formatMoney(payment.balance, currency)}`}
                  </span>
                </label>
                <AmountInput
                  {...errorProps(id, error)}
                  className="h-11 w-32 lg:h-9"
                  currency={currency}
                  value={typed.amounts[id] ?? ""}
                  readOnly={save.pending}
                  onChange={(amount) => {
                    const amounts = { ...typed.amounts, [id]: amount };
                    change({ amounts, received: totalOf(amounts, currency) });
                  }}
                />
                {error ? (
                  <p id={`${id}-error`} role="alert" className="w-full text-right text-destructive text-xs">
                    {error}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      </fieldset>
    </FormDialog>
  );
}
