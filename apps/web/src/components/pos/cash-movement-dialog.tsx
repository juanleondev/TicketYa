"use client";

import {
  CASH_MOVEMENT_REASON_LABELS,
  CASH_MOVEMENT_REASONS,
  type CashMovementDirection,
  type CashMovementReason,
  formatPEN,
} from "@ticketya/shared";
import { LoaderCircle, Minus, Plus } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  type CashMovementForm,
  type CashMovementFormCheck,
  checkCashMovementForm,
  needsCounterparty,
  type OpenLoanView,
  QUICK_CASH_AMOUNTS,
} from "@/lib/pos/cash";
import { centsToInput } from "@/lib/pos/money";

const COUNTERPARTY_LABEL: Partial<Record<CashMovementReason, string>> = {
  loan: "¿A quién se le presta?",
  loan_repayment: "¿Quién devuelve?",
};

const DIRECTIONS: Array<{ value: CashMovementDirection; label: string; icon: typeof Plus }> = [
  { value: "out", label: "Salida", icon: Minus },
  { value: "in", label: "Ingreso", icon: Plus },
];

/** First chip of each direction, preselected when the direction changes. */
const DEFAULT_REASON: Record<CashMovementDirection, CashMovementReason> = { out: "loan", in: "float" };

export function emptyCashMovementForm(direction: CashMovementDirection = "out"): CashMovementForm {
  return {
    direction,
    reason: DEFAULT_REASON[direction],
    amount: "",
    counterparty: "",
    note: "",
    loanId: null,
  };
}

/** Repayment linked to its loan, prefilled with what it still owes. */
export function repaymentForm(loan: OpenLoanView): CashMovementForm {
  return {
    direction: "in",
    reason: "loan_repayment",
    amount: centsToInput(loan.outstanding),
    counterparty: loan.counterparty,
    note: "",
    loanId: loan.id,
  };
}

interface CashMovementDialogProps {
  /** Null keeps the dialog closed. */
  initial: CashMovementForm | null;
  onClose: () => void;
  /** "Caja 1 · NV01 · Rosa". */
  subtitle: string;
  openLoans: readonly OpenLoanView[];
  /** Records the movement; resolves once it is stored (the dialog then closes). */
  onSave: (form: CashMovementForm, check: Extract<CashMovementFormCheck, { ok: true }>) => Promise<void>;
}

export function CashMovementDialog({ initial, onClose, subtitle, openLoans, onSave }: CashMovementDialogProps) {
  return (
    <Dialog open={initial !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg">Movimiento de caja</DialogTitle>
          <DialogDescription>{subtitle}</DialogDescription>
        </DialogHeader>
        {initial && <MovementForm initial={initial} openLoans={openLoans} onSave={onSave} />}
      </DialogContent>
    </Dialog>
  );
}

function MovementForm({
  initial,
  openLoans,
  onSave,
}: Pick<CashMovementDialogProps, "openLoans" | "onSave"> & { initial: CashMovementForm }) {
  const [form, setForm] = useState<CashMovementForm>(initial);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const update = (patch: Partial<CashMovementForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setError(null);
  };
  const selectedLoan = form.loanId ? openLoans.find((loan) => loan.id === form.loanId) : undefined;
  const counterpartyLabel = COUNTERPARTY_LABEL[form.reason];

  function chooseDirection(direction: CashMovementDirection) {
    if (direction === form.direction) return;
    update({ direction, reason: DEFAULT_REASON[direction], loanId: null, counterparty: "" });
  }

  function chooseReason(reason: CashMovementReason) {
    if (reason === form.reason) return;
    update({ reason, loanId: null, counterparty: "" });
  }

  function chooseLoan(loanId: string) {
    const loan = openLoans.find((open) => open.id === loanId);
    update(
      loan
        ? { loanId: loan.id, counterparty: loan.counterparty, amount: centsToInput(loan.outstanding) }
        : { loanId: null },
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const check = checkCashMovementForm(form, openLoans);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setSubmitting(true);
    try {
      await onSave(form, check);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      <fieldset className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
        <legend className="sr-only">Tipo de movimiento</legend>
        {DIRECTIONS.map(({ value, label, icon: Icon }) => {
          const pressed = form.direction === value;
          return (
            <Button
              key={value}
              type="button"
              variant={pressed ? "default" : "ghost"}
              aria-pressed={pressed}
              className="h-12 text-base"
              onClick={() => chooseDirection(value)}
            >
              <Icon aria-hidden />
              {label}
            </Button>
          );
        })}
      </fieldset>

      <fieldset className="grid gap-2">
        <legend className="mb-2 font-medium text-sm">Motivo</legend>
        <div className="flex flex-wrap gap-2">
          {CASH_MOVEMENT_REASONS[form.direction].map((reason) => {
            const pressed = form.reason === reason;
            return (
              <Button
                key={reason}
                type="button"
                variant={pressed ? "secondary" : "outline"}
                aria-pressed={pressed}
                className={pressed ? "h-11 rounded-full px-4 font-semibold text-primary" : "h-11 rounded-full px-4"}
                onClick={() => chooseReason(reason)}
              >
                {CASH_MOVEMENT_REASON_LABELS[reason]}
              </Button>
            );
          })}
        </div>
      </fieldset>

      {form.reason === "loan_repayment" && (
        <div className="grid gap-1.5">
          <Label htmlFor="cash-loan">Préstamo</Label>
          {openLoans.length === 0 ? (
            <p className="text-muted-foreground text-sm">No hay préstamos por cobrar.</p>
          ) : (
            <NativeSelect
              id="cash-loan"
              className="w-full [&_select]:h-12 [&_select]:text-base"
              value={form.loanId ?? ""}
              onChange={(event) => chooseLoan(event.target.value)}
            >
              <NativeSelectOption value="">Elige un préstamo</NativeSelectOption>
              {openLoans.map((loan) => (
                <NativeSelectOption key={loan.id} value={loan.id}>
                  {`${loan.counterparty} · debe ${formatPEN(loan.outstanding)}`}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </div>
      )}

      <div className="grid gap-2">
        <Label htmlFor="cash-amount">Monto</Label>
        <div className="relative">
          <span className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 font-medium text-lg text-muted-foreground">
            S/
          </span>
          <Input
            id="cash-amount"
            className="h-14 pl-12 text-right text-2xl tabular-nums md:text-2xl"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            value={form.amount}
            onFocus={(event) => event.target.select()}
            onChange={(event) => update({ amount: event.target.value })}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {QUICK_CASH_AMOUNTS.map((amount) => (
            <Button
              key={amount}
              type="button"
              variant="outline"
              className="h-11 px-3 tabular-nums"
              onClick={() => update({ amount: centsToInput(amount) })}
            >
              {formatPEN(amount)}
            </Button>
          ))}
        </div>
        {selectedLoan && (
          <p className="text-muted-foreground text-sm">
            Debe <span className="font-medium text-foreground tabular-nums">{formatPEN(selectedLoan.outstanding)}</span>
          </p>
        )}
      </div>

      {needsCounterparty(form.reason) && counterpartyLabel && (
        <div className="grid gap-1.5">
          <Label htmlFor="cash-counterparty">{counterpartyLabel}</Label>
          <Input
            id="cash-counterparty"
            className="h-12 text-base"
            maxLength={120}
            autoComplete="off"
            placeholder="Nombre"
            value={form.counterparty}
            onChange={(event) => update({ counterparty: event.target.value })}
          />
        </div>
      )}

      <div className="grid gap-1.5">
        <Label htmlFor="cash-note">Nota (opcional)</Label>
        <Input
          id="cash-note"
          className="h-12 text-base"
          maxLength={200}
          autoComplete="off"
          placeholder={form.reason === "loan" ? "Ej. devuelve el viernes" : "Ej. movilidad"}
          value={form.note}
          onChange={(event) => update({ note: event.target.value })}
        />
      </div>

      {error && (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      )}

      <Button
        type="submit"
        className="h-14 text-base shadow-md shadow-primary/20"
        disabled={submitting || (form.reason === "loan_repayment" && openLoans.length === 0)}
      >
        {submitting && <LoaderCircle className="animate-spin" aria-hidden />}
        {form.direction === "out" ? "Registrar salida" : "Registrar ingreso"}
      </Button>
    </form>
  );
}
