"use client";

import type { PendingRefund } from "@ticketya/erp-api/schemas/refunds";
import { toLimaDateString } from "@ticketya/shared";
import { useState } from "react";
import { FormDialog } from "@/components/form/fields";
import { newKey, useSave } from "@/components/form/save-dialog";
import { useWorkspace } from "@/components/shell/workspace";
import { formatMoney } from "@/lib/amounts";
import { InputError, parseResponse } from "@/lib/api";
import { checkRefund, documentName, type RefundTyped } from "@/lib/collections";
import { METHODS } from "@/lib/payment";
import { MoneyFields, onlyOnce } from "./money-fields";

/** `credit` stays as it was when it opened: after a lost answer, the same can be sent again to get it. */
export function RefundDialog({ credit, onClose }: { credit: PendingRefund; onClose: () => void }) {
  const { api } = useWorkspace();
  const { customer, sale, creditNote, currency, pending } = credit;
  const [today] = useState(() => toLimaDateString(new Date()));
  const [typed, setTyped] = useState<RefundTyped>({ amount: pending, date: today, method: "", reference: "" });
  const [checked, setChecked] = useState(false);
  const { errors, request } = checkRefund(typed, credit, today);
  // One for the whole form: if an answer was lost, sending it again with a correction must not be another refund.
  const [options] = useState(newKey);
  const save = useSave(async () => {
    setChecked(true);
    if (!request) throw new InputError("Revisa lo que está marcado.");
    return onlyOnce(
      parseResponse(api.refunds.$post({ json: request }, options)),
      "Esta devolución ya se registró con lo que escribiste antes. Cierra esta ventana y revísala en Devoluciones.",
    );
  }, onClose);
  const reason = creditNote
    ? `${documentName(creditNote)} de la ${documentName(sale)}`
    : `${documentName(sale)}, anulada`;
  return (
    <FormDialog
      title="Devolver dinero"
      description={`${customer?.name ?? "Sin cliente"} · ${reason}`}
      submitLabel="Registrar devolución"
      {...save}
    >
      <MoneyFields
        currency={currency}
        value={typed}
        errors={checked ? errors : {}}
        labels={{ amount: "Monto que devuelves", date: "Fecha de la devolución" }}
        hint={`Falta devolver ${formatMoney(pending, currency)}.`}
        methods={METHODS}
        readOnly={save.pending}
        onChange={(values) => setTyped((current) => ({ ...current, ...values }))}
      />
    </FormDialog>
  );
}
