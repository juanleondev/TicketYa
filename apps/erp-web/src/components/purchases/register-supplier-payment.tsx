"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PayableListQuery } from "@ticketya/erp-api/schemas/payables";
import { branchScope } from "@ticketya/erp-api/session";
import { toLimaDateString } from "@ticketya/shared";
import { HandCoinsIcon, Loader2Icon } from "lucide-react";
import { useState } from "react";
import { errorProps, MoneyFields, onlyOnce } from "@/components/collections/money-fields";
import { Field, FormDialog } from "@/components/form/fields";
import { newKey, useSave } from "@/components/form/save-dialog";
import { SpreadAmounts } from "@/components/form/spread-amounts";
import { placesQuery } from "@/components/inventory/places";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { formatMoney } from "@/lib/amounts";
import { apiErrorMessage, InputError, parseResponse } from "@/lib/api";
import { CURRENCY_NAMES, owedOf, spreadPayment, totalOf } from "@/lib/collections";
import { formatDate } from "@/lib/dates";
import { fetchAllRows } from "@/lib/list";
import { METHODS } from "@/lib/payment";
import { formatPurchase } from "@/lib/purchases";
import { checkSupplierPayment, debtAccounts, type SupplierPaymentTyped } from "@/lib/supplier-payments";
import { type Supplier, SupplierInput } from "./supplier-input";

type Filters = Partial<Pick<PayableListQuery, "branchId" | "currency">>;
type Debts = Awaited<ReturnType<ReturnType<typeof useDebts>>>;

/** What is owed to a supplier now, where they may pay it. With `purchaseId`, that one goes first. */
function useDebts(filters: Filters, purchaseId: string | undefined) {
  const { api, session } = useWorkspace();
  const client = useQueryClient();
  return async (supplierId: string) => {
    const [payables, { branches }] = await Promise.all([
      fetchAllRows(
        async (page) => {
          const { payables, total } = await parseResponse(
            api.payables.$get({ query: { ...page, ...filters, supplierId } }),
          );
          return { rows: payables, total };
        },
        ({ id }) => id,
        {},
      ),
      client.fetchQuery(placesQuery(api)),
    ]);
    const { write } = branchScope(session);
    const accounts = debtAccounts(payables, purchaseId)
      .filter(({ branchId }) => write === "all" || write.includes(branchId))
      .map((account) => ({ ...account, branchName: branches.find(({ id }) => id === account.branchId)?.name ?? "—" }));
    if (purchaseId && accounts[0]?.debts[0]?.id !== purchaseId) throw new InputError("Esta compra ya no tiene deuda.");
    if (accounts.length === 0) {
      const branch = branches.find(({ id }) => id === filters.branchId);
      throw new InputError(`No le debes nada en ${branch?.name ?? "las sucursales donde puedes registrar pagos"}.`);
    }
    return { supplierId, supplierName: payables[0]?.supplier.name ?? "", accounts };
  };
}

/**
 * Asks for the supplier when it is not known, and opens the form with what is owed at that moment. With
 * `purchaseId`, for all that is owed for that purchase.
 */
export function RegisterSupplierPayment({
  supplierId,
  purchaseId,
  filters,
  shown = true,
  disabledReason = null,
}: {
  supplierId?: string;
  purchaseId?: string;
  filters: Filters;
  /** Without the button, a form that was open stays: what it could not save must not look saved. */
  shown?: boolean;
  disabledReason?: string | null;
}) {
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const debts = useMutation({
    mutationFn: useDebts(filters, purchaseId),
    onSuccess: () => setAsking(false),
    // Someone else paid it meanwhile: the screen still shows the debt.
    onError: () => client.invalidateQueries({ queryKey: [purchaseId ? "purchase" : "list"] }),
  });
  const notice = disabledReason ?? (debts.error && !asking ? apiErrorMessage(debts.error) : null);
  return (
    <>
      {shown ? (
        <Button
          size="lg"
          className="h-11 lg:h-9"
          disabled={disabledReason !== null || debts.isPending}
          onClick={() => {
            debts.reset();
            if (supplierId) debts.mutate(supplierId);
            else setAsking(true);
          }}
        >
          {debts.isPending && !asking ? <Loader2Icon className="animate-spin" aria-hidden /> : <HandCoinsIcon />}{" "}
          Registrar pago
        </Button>
      ) : null}
      {notice && (shown || debts.error) ? (
        <p role={disabledReason ? undefined : "alert"} className="w-full max-w-xs text-muted-foreground text-xs">
          {notice}
        </p>
      ) : null}
      {asking ? (
        <SupplierDialog
          pending={debts.isPending}
          error={debts.error}
          onChoose={debts.mutate}
          onClose={() => {
            setAsking(false);
            debts.reset();
          }}
        />
      ) : null}
      {debts.data ? <PaymentDialog {...debts.data} purchaseId={purchaseId} onClose={debts.reset} /> : null}
    </>
  );
}

function SupplierDialog({
  pending,
  error,
  onChoose,
  onClose,
}: {
  pending: boolean;
  error: Error | null;
  onChoose: (supplierId: string) => void;
  onClose: () => void;
}) {
  const [supplier, setSupplier] = useState<Supplier | null>(null);
  const [missing, setMissing] = useState(false);
  const wrong = missing && !supplier ? "Elige el proveedor." : undefined;
  return (
    <FormDialog
      title="Registrar pago"
      description="Elige a quién le pagaste para ver lo que le debes."
      submitLabel="Continuar"
      pending={pending}
      error={error}
      onClose={onClose}
      onSubmit={() => {
        setMissing(true);
        if (supplier) onChoose(supplier.id);
      }}
    >
      <Field label="Proveedor" htmlFor="payee" error={wrong}>
        <SupplierInput {...errorProps("payee", wrong)} value={supplier} onChange={setSupplier} />
      </Field>
    </FormDialog>
  );
}

/** `accounts` stays as it was when it opened: after a lost answer, the same can be sent again to get it. */
function PaymentDialog({
  supplierId,
  supplierName,
  accounts,
  purchaseId,
  onClose,
}: Debts & { purchaseId?: string; onClose: () => void }) {
  const { api } = useWorkspace();
  const [today] = useState(() => toLimaDateString(new Date()));
  const [initial] = useState(() => {
    const owed = (purchaseId && accounts[0]?.debts[0]?.payment.balance) || "";
    return { key: accounts[0]?.key ?? "", paid: owed, amounts: purchaseId ? { [purchaseId]: owed } : {} };
  });
  const [key, setKey] = useState(initial.key);
  const [typed, setTyped] = useState<SupplierPaymentTyped>({
    ...{ method: "", reference: "", paidDate: today, paid: initial.paid, amounts: initial.amounts },
  });
  const change = (values: Partial<SupplierPaymentTyped>) => setTyped((current) => ({ ...current, ...values }));
  const [checked, setChecked] = useState(false);
  const { currency, debts } = accounts.find((one) => one.key === key) as Debts["accounts"][number];
  const { errors: found, request } = checkSupplierPayment(typed, { supplierId, currency, debts, today });
  const errors = checked ? found : {};
  // One for the whole form: if an answer was lost, sending it again with a correction must not be another payment.
  const [options] = useState(newKey);
  const save = useSave(async () => {
    setChecked(true);
    if (!request) throw new InputError("Revisa lo que está marcado.");
    return onlyOnce(
      parseResponse(api["supplier-payments"].$post({ json: request }, options)),
      "Este pago ya se registró con lo que escribiste antes. Cierra esta ventana y revísalo.",
    );
  }, onClose);
  const several = new Set(accounts.map(({ branchId }) => branchId)).size > 1;

  return (
    <FormDialog title="Registrar pago" description={supplierName} submitLabel="Registrar pago" {...save}>
      {accounts.length > 1 ? (
        <Field label="Qué deuda pagas" htmlFor="account" hint="Cada pago es de una sola sucursal y moneda.">
          <NativeSelect
            id="account"
            className="w-full"
            value={key}
            disabled={save.pending}
            onChange={(event) => {
              setKey(event.target.value);
              change({ paid: "", amounts: {} });
            }}
          >
            {accounts.map((one) => (
              <option key={one.key} value={one.key}>
                {[several ? one.branchName : null, CURRENCY_NAMES[one.currency]].filter(Boolean).join(", ")}:{" "}
                {formatMoney(owedOf(one.debts), one.currency)}
              </option>
            ))}
          </NativeSelect>
        </Field>
      ) : null}
      <MoneyFields
        currency={currency}
        value={{ ...typed, amount: typed.paid, date: typed.paidDate }}
        errors={{ amount: errors.paid, date: errors.paidDate, method: errors.method }}
        labels={{ amount: "Monto pagado", date: "Fecha del pago" }}
        hint={`Debes ${formatMoney(owedOf(debts), currency)}.`}
        methods={METHODS}
        readOnly={save.pending}
        onChange={({ amount, date, ...values }) =>
          change({
            ...values,
            ...(date === undefined ? {} : { paidDate: date }),
            ...(amount === undefined ? {} : { paid: amount, amounts: spreadPayment(amount, debts, currency) }),
          })
        }
      />
      <SpreadAmounts
        legend="Compras que paga"
        order={purchaseId ? "Empezamos por la compra que abriste." : "Empezamos por la que vence primero."}
        rows={debts.map(({ id, purchase, dueDate, payment }) => ({
          id,
          name: formatPurchase(purchase),
          detail: `Vence el ${formatDate(dueDate)} · Debes ${formatMoney(payment.balance, currency)}`,
        }))}
        currency={currency}
        amounts={typed.amounts}
        errors={errors}
        readOnly={save.pending}
        onChange={(amounts) => change({ amounts, paid: totalOf(amounts, currency) })}
      />
    </FormDialog>
  );
}
