"use client";

import type { Party } from "@ticketya/erp-api/schemas/parties";
import type { PaymentMethodKind } from "@ticketya/shared";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useId } from "react";
import { AmountInput } from "@/components/form/amount-input";
import { DateInput } from "@/components/form/date-input";
import { Field } from "@/components/form/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { Currency } from "@/lib/amounts";
import { formatCredit } from "@/lib/parties";
import {
  type CheckedPayment,
  CONDITIONS,
  type DraftInstalment,
  type DraftPayment,
  MAX_INSTALMENTS,
  MAX_PAYMENTS,
  METHODS,
  newPayment,
  type PaymentDraft,
  remaining,
  spread,
} from "@/lib/payment";
import { Choice } from "./choice";

/** At once, with one or several methods, or on credit, whole or in instalments. */
export function PaymentForm({
  payment,
  checked,
  showErrors,
  total,
  currency,
  customer,
  today,
  onChange,
}: {
  payment: PaymentDraft;
  checked: CheckedPayment;
  showErrors: boolean;
  /** Null while there is nothing to pay. */
  total: string | null;
  currency: Currency;
  customer: Party | null;
  today: string;
  onChange: (changes: Partial<PaymentDraft>) => void;
}) {
  const id = useId();
  const { payments, instalments } = payment;
  const several = payments.length > 1;
  const term = customer && Number(customer.creditLimit) > 0 ? customer.paymentTermDays : 0;
  const error = showErrors ? checked.error : undefined;
  const canSpread =
    showErrors && !checked.request && payment.condition === "credit" && instalments.length > 0 && term > 0 && total;
  const errorsOf = (key: string) => (showErrors && checked.rows[key]) || {};
  const setPayment = (key: string, changes: Partial<DraftPayment>) =>
    onChange({ payments: payments.map((row) => (row.key === key ? { ...row, ...changes } : row)) });
  const setInstalment = (key: string, changes: Partial<DraftInstalment>) =>
    onChange({ instalments: instalments.map((row) => (row.key === key ? { ...row, ...changes } : row)) });

  function addPayment() {
    const [first] = payments;
    // The one that was alone paid everything.
    const before = several || !first ? payments : [{ ...first, amount: first.amount || (total ?? "") }];
    onChange({ payments: [...before, newPayment(remaining(total ?? "0", before, currency), "transfer")] });
  }

  const amountField = (row: { key: string; amount: string }, change: (amount: string) => void) => {
    const { amount: wrong } = errorsOf(row.key);
    return (
      <Field label="Monto" htmlFor={`${id}-${row.key}-amount`} error={wrong}>
        <AmountInput
          id={`${id}-${row.key}-amount`}
          currency={currency}
          className="h-11 w-32 lg:h-9"
          value={row.amount}
          aria-invalid={wrong || error ? true : undefined}
          aria-describedby={wrong ? `${id}-${row.key}-amount-error` : undefined}
          onChange={change}
        />
      </Field>
    );
  };
  const remove = (label: string, onClick: () => void) => (
    <Button
      variant="ghost"
      size="icon-lg"
      className="mt-6 size-11 text-muted-foreground lg:size-9"
      aria-label={label}
      onClick={onClick}
    >
      <Trash2Icon />
    </Button>
  );

  return (
    <div className="grid gap-4">
      <Choice
        legend="Condición"
        name="payment-condition"
        options={CONDITIONS}
        value={payment.condition}
        onChange={(condition) => onChange({ condition })}
      />
      {payment.condition === "cash" ? (
        <>
          <ul aria-label="Pagos" className="grid gap-3">
            {payments.map((row, index) => (
              <li key={row.key} aria-label={`Pago ${index + 1}`} className="flex flex-wrap items-start gap-3">
                <Field label="Medio de pago" htmlFor={`${id}-${row.key}-method`}>
                  <NativeSelect
                    id={`${id}-${row.key}-method`}
                    className="h-11 w-44 lg:h-9"
                    value={row.method}
                    onChange={(event) => setPayment(row.key, { method: event.target.value as PaymentMethodKind })}
                  >
                    {Object.entries(METHODS).map(([method, label]) => (
                      <NativeSelectOption key={method} value={method}>
                        {label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                {several ? amountField(row, (amount) => setPayment(row.key, { amount })) : null}
                {row.method === "cash" ? null : (
                  <Field label="N.º de operación" htmlFor={`${id}-${row.key}-reference`}>
                    <Input
                      id={`${id}-${row.key}-reference`}
                      className="h-11 w-44 lg:h-9"
                      placeholder="Opcional"
                      autoComplete="off"
                      maxLength={100}
                      value={row.reference}
                      onChange={(event) => setPayment(row.key, { reference: event.target.value })}
                    />
                  </Field>
                )}
                {several
                  ? remove(`Quitar pago ${index + 1}`, () =>
                      onChange({ payments: payments.filter(({ key }) => key !== row.key) }),
                    )
                  : null}
              </li>
            ))}
          </ul>
          <div>
            <Button
              variant="outline"
              size="lg"
              className="h-11 lg:h-9"
              disabled={!total || payments.length >= MAX_PAYMENTS}
              onClick={addPayment}
            >
              <PlusIcon /> Otro medio de pago
            </Button>
          </div>
        </>
      ) : (
        <>
          {customer ? <p className="text-muted-foreground text-sm">Crédito: {formatCredit(customer)}.</p> : null}
          {term > 0 ? (
            <div className="flex flex-wrap items-start gap-3">
              <Field label="Cuotas" htmlFor={`${id}-count`}>
                <NativeSelect
                  id={`${id}-count`}
                  className="h-11 w-28 lg:h-9"
                  value={String(instalments.length || 1)}
                  disabled={!total}
                  onChange={(event) => {
                    const count = Number(event.target.value);
                    onChange({ instalments: count > 1 && total ? spread(total, count, today, term) : [] });
                  }}
                >
                  {Array.from({ length: Math.min(MAX_INSTALMENTS, term) }, (_, index) => String(index + 1)).map(
                    (count) => (
                      <NativeSelectOption key={count} value={count}>
                        {count}
                      </NativeSelectOption>
                    ),
                  )}
                </NativeSelect>
              </Field>
              {instalments.length === 0 ? (
                <Field
                  label="Días para pagar"
                  htmlFor={`${id}-days`}
                  error={showErrors ? checked.days : undefined}
                  hint={checked.days ? undefined : checked.summary}
                >
                  <Input
                    id={`${id}-days`}
                    inputMode="numeric"
                    autoComplete="off"
                    className="h-11 w-28 lg:h-9"
                    placeholder={String(term)}
                    value={payment.days}
                    aria-invalid={showErrors && checked.days ? true : undefined}
                    aria-describedby={showErrors && checked.days ? `${id}-days-error` : undefined}
                    onChange={(event) => onChange({ days: event.target.value })}
                  />
                </Field>
              ) : null}
            </div>
          ) : null}
          {instalments.length > 0 && term > 0 ? (
            <ul aria-label="Cuotas" className="grid gap-3">
              {instalments.map((row, index) => {
                const { dueDate: wrong } = errorsOf(row.key);
                return (
                  <li key={row.key} aria-label={`Cuota ${index + 1}`} className="flex flex-wrap items-start gap-3">
                    <Field label="Vence" htmlFor={`${id}-${row.key}-due`} error={wrong}>
                      <DateInput
                        id={`${id}-${row.key}-due`}
                        value={row.dueDate}
                        aria-invalid={wrong ? true : undefined}
                        aria-describedby={wrong ? `${id}-${row.key}-due-error` : undefined}
                        onChange={(dueDate) => setInstalment(row.key, { dueDate })}
                      />
                    </Field>
                    {amountField(row, (amount) => setInstalment(row.key, { amount }))}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      )}
      {error || canSpread ? (
        <div className="flex flex-wrap items-center gap-3">
          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}
          {canSpread ? (
            <Button
              variant="outline"
              onClick={() =>
                onChange({ instalments: spread(total ?? "0", Math.min(instalments.length, term), today, term) })
              }
            >
              Repartir de nuevo
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
