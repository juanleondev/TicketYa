"use client";

import { type Cents, formatPEN, newId, type PaymentMethod } from "@ticketya/shared";
import { LoaderCircle, Plus, X } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { CartCustomer } from "@/lib/pos/cart";
import { checkDocument, type DocumentRequest } from "@/lib/pos/document";
import { centsToInput } from "@/lib/pos/money";
import {
  checkPayments,
  MAX_PAYMENT_LINES,
  type PaymentCheck,
  type PaymentLine,
  quickTenderOptions,
} from "@/lib/pos/payments";
import { acceptsVoucher, discardUnattachedVouchers } from "@/lib/pos/vouchers";
import { cn } from "@/lib/utils";
import { DocumentField } from "./document-field";
import { VoucherField } from "./voucher-field";

interface PaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  total: Cents;
  methods: readonly PaymentMethod[];
  /** Null in a business without the ERP: nothing to choose. */
  request: DocumentRequest | null;
  onRequestChange: (request: DocumentRequest) => void;
  /** Customer of the sale, offered again when the document changes. */
  customer: CartCustomer | null;
  hasFreeLine: boolean;
  /** The boleta or factura can be printed right after charging. */
  documentComesNow: boolean;
  /** Issues the note; resolves once it is stored (the dialog then closes). */
  onConfirm: (check: PaymentCheck) => Promise<void>;
}

export function PaymentDialog({ open, onOpenChange, ...form }: PaymentDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg">Cobrar</DialogTitle>
          <DialogDescription>
            Total a cobrar: <strong className="text-foreground text-base tabular-nums">{formatPEN(form.total)}</strong>
          </DialogDescription>
        </DialogHeader>
        {open && <PaymentForm {...form} onCancel={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function PaymentForm({
  total,
  methods,
  request,
  onRequestChange,
  customer,
  hasFreeLine,
  documentComesNow,
  onConfirm,
  onCancel,
}: Omit<PaymentDialogProps, "open" | "onOpenChange"> & { onCancel: () => void }) {
  const defaultMethod = methods.find((method) => method.kind === "cash") ?? methods[0];
  const [lines, setLines] = useState<PaymentLine[]>(() =>
    total > 0 && defaultMethod
      ? [{ id: newId(), methodId: defaultMethod.id, amount: centsToInput(total), reference: "", voucherId: null }]
      : [],
  );
  const [tendered, setTendered] = useState("");
  const [showErrors, setShowErrors] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const documentRef = useRef<HTMLFieldSetElement>(null);

  // Photos taken on this register while the dialog is open; the ones no issued note uses are dropped on close.
  const localPhotos = useRef<string[]>([]);
  useEffect(() => () => void discardUnattachedVouchers(localPhotos.current), []);

  const check = useMemo(() => checkPayments(total, lines, methods, tendered), [total, lines, methods, tendered]);
  const documentCheck = request && checkDocument(request, total);
  const methodById = useMemo(() => new Map(methods.map((method) => [method.id, method])), [methods]);

  function updateLine(id: string, patch: Partial<PaymentLine>) {
    setLines((current) => current.map((line) => (line.id === id ? { ...line, ...patch } : line)));
  }

  function addLine() {
    const used = new Set(lines.map((line) => line.methodId));
    const method = methods.find((m) => !used.has(m.id)) ?? defaultMethod;
    if (!method) return;
    const amount = check.remaining > 0 ? centsToInput(check.remaining) : "";
    setLines((current) => [...current, { id: newId(), methodId: method.id, amount, reference: "", voucherId: null }]);
  }

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (!check.ok || documentCheck) {
      setShowErrors(true);
      // It is at the top, and may be out of sight from the button.
      if (documentCheck)
        requestAnimationFrame(() => documentRef.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
      return;
    }
    setSubmitting(true);
    try {
      await onConfirm(check);
    } finally {
      setSubmitting(false);
    }
  }

  if (total > 0 && methods.length === 0) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          No hay métodos de pago activos. Un administrador debe activarlos en Ajustes y la caja los recibirá al
          sincronizar.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <form onSubmit={confirm} className="grid gap-4" noValidate>
      {request && (
        <DocumentField
          ref={documentRef}
          request={request}
          onChange={onRequestChange}
          customer={customer}
          total={total}
          check={documentCheck}
          showErrors={showErrors}
          hasFreeLine={hasFreeLine}
          comesNow={documentComesNow}
        />
      )}
      {total === 0 && lines.length === 0 && (
        <p className="text-muted-foreground text-sm">El total es S/ 0.00: no se requiere pago.</p>
      )}
      <ul className="grid gap-3">
        {lines.map((line, index) => {
          const method = methodById.get(line.methodId);
          const error = showErrors ? check.lineErrors[line.id] : undefined;
          return (
            <li key={line.id} className="grid gap-2 rounded-lg border p-3">
              <div className="grid grid-cols-[1fr_8rem_auto] items-end gap-2">
                <div className="grid gap-1.5">
                  <Label htmlFor={`method-${line.id}`}>Método {lines.length > 1 ? index + 1 : ""}</Label>
                  <NativeSelect
                    id={`method-${line.id}`}
                    className="w-full [&_select]:h-12 [&_select]:text-base"
                    value={line.methodId}
                    onChange={(event) => updateLine(line.id, { methodId: event.target.value })}
                  >
                    {methods.map((m) => (
                      <NativeSelectOption key={m.id} value={m.id}>
                        {m.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`amount-${line.id}`}>Monto S/</Label>
                  <Input
                    id={`amount-${line.id}`}
                    className="h-12 text-right text-lg tabular-nums"
                    inputMode="decimal"
                    autoComplete="off"
                    value={line.amount}
                    onFocus={(event) => event.target.select()}
                    onChange={(event) => updateLine(line.id, { amount: event.target.value })}
                    aria-invalid={error !== undefined}
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-lg"
                  className="size-12"
                  onClick={() => setLines((current) => current.filter((l) => l.id !== line.id))}
                  aria-label="Quitar pago"
                  disabled={lines.length === 1 && total > 0}
                >
                  <X />
                </Button>
              </div>
              {method?.requiresReference && (
                <div className="grid gap-1.5">
                  <Label htmlFor={`reference-${line.id}`}>N.º de operación</Label>
                  <Input
                    id={`reference-${line.id}`}
                    className="h-12 text-base"
                    inputMode="numeric"
                    maxLength={64}
                    autoComplete="off"
                    value={line.reference}
                    onChange={(event) => updateLine(line.id, { reference: event.target.value })}
                    aria-invalid={error !== undefined}
                  />
                </div>
              )}
              {acceptsVoucher(method) && method && (
                <VoucherField
                  value={line.voucherId}
                  onChange={(voucherId) => updateLine(line.id, { voucherId })}
                  onLocalPhoto={(voucherId) => localPhotos.current.push(voucherId)}
                  purpose={`${method.name} · S/ ${line.amount || "0.00"}`}
                />
              )}
              {error && (
                <p className="text-destructive text-sm" role="alert">
                  {error}
                </p>
              )}
            </li>
          );
        })}
      </ul>

      {lines.length < MAX_PAYMENT_LINES && methods.length > 0 && (
        <Button type="button" variant="outline" className="h-11" onClick={addLine}>
          <Plus aria-hidden />
          Agregar otro método
        </Button>
      )}

      {check.cashAmount > 0 && (
        <div className="grid gap-2 rounded-lg bg-muted/60 p-3">
          <Label htmlFor="tendered">Efectivo recibido (opcional)</Label>
          <div className="flex flex-wrap gap-2">
            <Input
              id="tendered"
              className="h-12 w-32 text-right text-lg tabular-nums"
              inputMode="decimal"
              autoComplete="off"
              placeholder={centsToInput(check.cashAmount)}
              value={tendered}
              onChange={(event) => setTendered(event.target.value)}
            />
            {quickTenderOptions(check.cashAmount).map((amount) => (
              <Button
                key={amount}
                type="button"
                variant="outline"
                className="h-12 px-3 tabular-nums"
                onClick={() => setTendered(centsToInput(amount))}
              >
                {formatPEN(amount)}
              </Button>
            ))}
          </div>
          {check.change !== null && (
            <p className="font-semibold text-lg">
              Vuelto: <span className="tabular-nums">{formatPEN(check.change)}</span>
            </p>
          )}
        </div>
      )}

      <dl className="grid grid-cols-2 gap-1 text-base">
        <dt className="text-muted-foreground">Pagado</dt>
        <dd className="text-right tabular-nums">{formatPEN(check.paid)}</dd>
        {check.remaining !== 0 && (
          <>
            <dt className={cn(check.remaining > 0 ? "text-warning" : "text-destructive")}>
              {check.remaining > 0 ? "Falta" : "Excede"}
            </dt>
            <dd className="text-right font-semibold tabular-nums">{formatPEN(Math.abs(check.remaining))}</dd>
          </>
        )}
      </dl>

      {showErrors && check.errors.length > 0 && (
        <Alert variant="destructive">
          <AlertDescription>
            <ul className="list-disc pl-4">
              {check.errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" className="h-12 px-5 text-base" onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" className="h-12 px-6 text-base" disabled={submitting}>
          {submitting && <LoaderCircle className="animate-spin" aria-hidden />}
          Emitir nota de venta
        </Button>
      </DialogFooter>
    </form>
  );
}
