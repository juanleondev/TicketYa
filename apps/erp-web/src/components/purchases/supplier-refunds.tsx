"use client";

import type { Purchase, SupplierRefund } from "@ticketya/erp-api/schemas/purchases";
import { formatLimaDateTime, toLimaDateString } from "@ticketya/shared";
import { HandCoinsIcon } from "lucide-react";
import { useState } from "react";
import { MoneyFields, onlyOnce } from "@/components/collections/money-fields";
import { VoidDialog } from "@/components/collections/void-dialog";
import { FormDialog } from "@/components/form/fields";
import { newKey, useSave } from "@/components/form/save-dialog";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/amounts";
import { InputError, parseResponse } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import { METHODS } from "@/lib/payment";
import { checkSupplierRefund, type SupplierRefundTyped } from "@/lib/supplier-payments";
import { cn } from "@/lib/utils";
import { canBuyIn } from "./purchase-list";

/** `owes`: what the supplier has to give back. Without it there is no button, but a form that was open stays. */
export function RegisterSupplierRefund({ purchase, owes }: { purchase: Purchase; owes: string | null }) {
  // As it was when it opened: after a lost answer, the same can be sent again to get it.
  const [opened, setOpened] = useState<string | null>(null);
  return (
    <>
      {owes ? (
        <Button size="lg" className="h-11 lg:h-9" onClick={() => setOpened(owes)}>
          <HandCoinsIcon /> Registrar reembolso
        </Button>
      ) : null}
      {opened ? <RefundDialog purchase={purchase} owes={opened} onClose={() => setOpened(null)} /> : null}
    </>
  );
}

function RefundDialog({ purchase, owes, onClose }: { purchase: Purchase; owes: string; onClose: () => void }) {
  const { api } = useWorkspace();
  const { id, currency, supplier } = purchase;
  const [today] = useState(() => toLimaDateString(new Date()));
  const [typed, setTyped] = useState<SupplierRefundTyped>({ amount: owes, date: today, method: "", reference: "" });
  const [checked, setChecked] = useState(false);
  const { errors, request } = checkSupplierRefund(typed, { ...purchase, owes }, today);
  // One for the whole form: if an answer was lost, sending it again with a correction must not be another refund.
  const [options] = useState(newKey);
  const save = useSave(async () => {
    setChecked(true);
    if (!request) throw new InputError("Revisa lo que está marcado.");
    return onlyOnce(
      parseResponse(api.purchases[":id"].refunds.$post({ param: { id }, json: request }, options)),
      "Este reembolso ya se registró con lo que escribiste antes. Cierra esta ventana y revísalo.",
    );
  }, onClose);
  return (
    <FormDialog
      title="Registrar reembolso"
      description={`Dinero que te devolvió ${supplier?.name ?? "tu proveedor"}`}
      submitLabel="Registrar reembolso"
      {...save}
    >
      <MoneyFields
        currency={currency}
        value={typed}
        errors={checked ? errors : {}}
        labels={{ amount: "Monto que te devolvió", date: "Fecha del reembolso" }}
        hint={`Te debe ${formatMoney(owes, currency)}.`}
        methods={METHODS}
        readOnly={save.pending}
        onChange={(values) => setTyped((current) => ({ ...current, ...values }))}
      />
    </FormDialog>
  );
}

/** The money that the supplier gave back, the void ones too. */
export function SupplierRefunds({ purchase }: { purchase: Purchase }) {
  const { api, session } = useWorkspace();
  const { id, refunds, currency, supplier } = purchase;
  const [voiding, setVoiding] = useState<SupplierRefund | null>(null);
  if (refunds.length === 0) return null;
  // Only the owner, as in the API: whoever received the money must not be able to say that it never came.
  const canVoid = session.roles.includes("owner");
  return (
    <section className="rounded-xl border bg-card p-4 shadow-sm" aria-labelledby="refunds">
      <h2 id="refunds" className="font-medium">
        Reembolsos del proveedor
      </h2>
      {canBuyIn(session, purchase.branchId) && refunds.some(({ voidedAt }) => !voidedAt) ? (
        <p className="mt-1 text-muted-foreground text-sm">
          Para anular los pagos o las notas de esta compra, primero el dueño debe anular sus reembolsos.
        </p>
      ) : null}
      <ul className="mt-3 grid gap-3 text-sm">
        {refunds.map((refund) => (
          <li key={refund.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-t pt-3">
            <div className="min-w-0">
              <p className="font-medium tabular-nums">{formatDate(refund.refundedDate)}</p>
              <p className="wrap-anywhere text-muted-foreground">
                {[METHODS[refund.method], refund.reference].filter(Boolean).join(" · ")}
              </p>
              {refund.voidedAt ? (
                <p className="wrap-anywhere text-muted-foreground">
                  Anulado el {formatLimaDateTime(refund.voidedAt)}: {refund.voidReason}
                </p>
              ) : null}
            </div>
            <div className="flex items-center gap-3">
              <p className={cn("font-medium tabular-nums", refund.voidedAt && "text-muted-foreground line-through")}>
                {formatMoney(refund.amount, currency)}
              </p>
              {canVoid && !refund.voidedAt ? (
                <Button variant="destructive" className="h-11 lg:h-8" onClick={() => setVoiding(refund)}>
                  Anular reembolso
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {voiding ? (
        <VoidDialog
          title={`¿Anular el reembolso de ${formatMoney(voiding.amount, currency)}?`}
          description={`${supplier?.name ?? "Tu proveedor"} volverá a deberte este monto. El reembolso queda en la compra como anulado y no se puede reactivar.`}
          submitLabel="Anular reembolso"
          send={(json, options) =>
            parseResponse(
              api.purchases[":id"].refunds[":refundId"].void.$post(
                { param: { id, refundId: voiding.id }, json },
                options,
              ),
            )
          }
          onClose={() => setVoiding(null)}
        />
      ) : null}
    </section>
  );
}
