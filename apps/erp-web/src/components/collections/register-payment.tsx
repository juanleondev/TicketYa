"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { branchScope } from "@ticketya/erp-api/session";
import { toLimaDateString } from "@ticketya/shared";
import { HandCoinsIcon, Loader2Icon } from "lucide-react";
import { useState } from "react";
import { Field, FormDialog } from "@/components/form/fields";
import { newKey, useSave } from "@/components/form/save-dialog";
import { SpreadAmounts } from "@/components/form/spread-amounts";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { formatMoney } from "@/lib/amounts";
import { apiErrorMessage, InputError, parseResponse } from "@/lib/api";
import {
  COLLECTION_METHODS,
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
import { MoneyFields, onlyOnce } from "./money-fields";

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
    return onlyOnce(
      parseResponse(api.collections.$post({ json: request }, options)),
      "Este cobro ya se registró con lo que escribiste antes. Cierra esta ventana y revísalo.",
    );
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
      <MoneyFields
        currency={currency}
        value={{ ...typed, amount: typed.received, date: typed.receivedDate }}
        errors={{ amount: errors.received, date: errors.receivedDate, method: errors.method }}
        labels={{ amount: "Monto recibido", date: "Fecha del cobro" }}
        hint={`Debe ${formatMoney(owedOf(documents), currency)}.`}
        methods={COLLECTION_METHODS}
        readOnly={save.pending}
        onChange={({ amount, date, ...values }) =>
          change({
            ...values,
            ...(date === undefined ? {} : { receivedDate: date }),
            ...(amount === undefined ? {} : { received: amount, amounts: spreadPayment(amount, documents, currency) }),
          })
        }
      />
      <SpreadAmounts
        legend="Comprobantes que paga"
        order="Empezamos por el que vence primero."
        rows={documents.map((document) => ({
          id: document.id,
          name: documentName(document),
          detail: `Vence el ${formatDate(document.payment.nextDueDate ?? "")} · Debe ${formatMoney(document.payment.balance, currency)}`,
        }))}
        currency={currency}
        amounts={typed.amounts}
        errors={errors}
        readOnly={save.pending}
        onChange={(amounts) => change({ amounts, received: totalOf(amounts, currency) })}
      />
    </FormDialog>
  );
}
