import type { AttentionDocument } from "@ticketya/erp-api/schemas/sunat-attention";
import { toLimaDateString } from "@ticketya/shared";
import { type ReactNode, useState } from "react";
import { DateInput } from "@/components/form/date-input";
import { Field, FormDialog, TextField } from "@/components/form/fields";
import { useSave } from "@/components/form/save-dialog";
import { useWorkspace } from "@/components/shell/workspace";
import { InputError, parseResponse } from "@/lib/api";
import {
  asksGoods,
  asksPortal,
  type ClosingTyped,
  checkClosing,
  closingsOf,
  describeClosing,
  goodsOf,
  isConflict,
  needsAnother,
} from "@/lib/close-document";
import { useSaveKey } from "@/lib/save-key";

const GOODS = {
  never_left: "No, nunca salieron",
  returned: "Sí, y ya volvieron",
  with_customer: "Sí, y los tiene el cliente",
};

/** The owner settles a document that the sending cannot. `onClosed` gets if the sale is to be issued again. */
export function CloseDocumentDialog({
  document,
  name,
  onClose,
  onClosed,
}: {
  /** As it was when it opened: the list is read again behind. */
  document: AttentionDocument;
  name: string;
  onClose: () => void;
  onClosed: (issueAgain: boolean) => void;
}) {
  const { api } = useWorkspace();
  const saveKey = useSaveKey();
  const [typed, setTyped] = useState<ClosingTyped>({
    as: "",
    reason: "",
    checkedInSunat: false,
    goods: "",
    back: null,
  });
  const [checked, setChecked] = useState(false);
  const change = (values: Partial<ClosingTyped>) => setTyped((current) => ({ ...current, ...values }));
  const { errors, request } = checkClosing(typed, document);
  const shown = checked ? errors : {};
  const save = useSave(async () => {
    setChecked(true);
    if (!request) throw new InputError("Revisa lo que está marcado.");
    await parseResponse(
      api["sales-documents"][":id"].close.$post({ param: { id: document.id }, json: request }, saveKey(request)),
    );
    onClosed(needsAnother(typed, document));
  }, onClose);
  const { as, goods, back } = typed;
  return (
    <FormDialog
      destructive
      title={`Cerrar ${name}`}
      description={
        document.fromRegister
          ? "Es de una venta de caja: solo se puede confirmar que es este mismo. Si es de otro, avísanos."
          : "Ya no se enviará a SUNAT. No se borra, y esto no se puede deshacer."
      }
      submitLabel="Cerrar comprobante"
      {...save}
    >
      <Options legend="¿Qué pasó?" error={shown.as} disabled={save.pending}>
        {closingsOf(document).map((option) => (
          <Option
            key={option}
            name="as"
            {...describeClosing(option, document)}
            checked={as === option}
            // An answer about the goods that no longer fits must not stay.
            onChange={() =>
              change({ as: option, ...(goods && !goodsOf(option).includes(goods) && { goods: "", back: null }) })
            }
          />
        ))}
      </Options>
      {asksPortal(document) ? (
        <Options legend="En el portal de SUNAT" error={shown.checkedInSunat} disabled={save.pending}>
          <Option
            type="checkbox"
            name="checkedInSunat"
            label="Busqué este número en el portal"
            description={
              isConflict(document)
                ? "Y miré de quién es el comprobante que aparece."
                : "Y no aparece. Hace falta si SUNAT pudo recibirlo."
            }
            checked={typed.checkedInSunat}
            onChange={(checkedInSunat) => change({ checkedInSunat })}
          />
        </Options>
      ) : null}
      {asksGoods(as, document) ? (
        <>
          <Options legend="¿Los productos salieron del almacén?" error={shown.goods} disabled={save.pending}>
            {as
              ? goodsOf(as).map((option) => (
                  <Option
                    key={option}
                    name="goods"
                    label={GOODS[option]}
                    checked={goods === option}
                    onChange={() => change({ goods: option })}
                  />
                ))
              : null}
          </Options>
          {goods === "returned" ? (
            <Options legend="¿Cuándo volvieron?" error={shown.back} disabled={save.pending}>
              <Option name="when" label="Ahora" checked={back === null} onChange={() => change({ back: null })} />
              <Option
                name="when"
                label="Antes"
                description="Así no se cuentan dos veces si ya hiciste un conteo."
                checked={back !== null}
                onChange={() => change({ back: { day: toLimaDateString(new Date()), time: "" } })}
              />
              {back ? (
                <div className="flex flex-wrap gap-3">
                  <Field label="Día" htmlFor="backDay">
                    <DateInput
                      id="backDay"
                      className="[&>input]:h-11 lg:[&>input]:h-9"
                      value={back.day}
                      readOnly={save.pending}
                      onChange={(day) => change({ back: { ...back, day } })}
                    />
                  </Field>
                  <TextField
                    name="backTime"
                    label="Hora"
                    type="time"
                    value={back.time}
                    onChange={(event) => change({ back: { ...back, time: event.target.value } })}
                  />
                </div>
              ) : null}
            </Options>
          ) : null}
          <p className="text-muted-foreground text-sm">
            El stock y la deuda de esta venta se devuelven, y lo que el cliente pagó queda por devolver.
            {needsAnother(typed, document) ? " Si todavía no emitiste el nuevo comprobante, hazlo enseguida." : null}
          </p>
        </>
      ) : null}
      <Field label="Motivo" htmlFor="reason" error={shown.reason} hint="Queda en el historial de cambios.">
        <textarea
          id="reason"
          name="reason"
          rows={2}
          maxLength={500}
          className="w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          aria-invalid={Boolean(shown.reason)}
          aria-describedby={shown.reason ? "reason-error" : undefined}
          value={typed.reason}
          readOnly={save.pending}
          onChange={(event) => change({ reason: event.target.value })}
        />
      </Field>
    </FormDialog>
  );
}

function Options({
  legend,
  error,
  disabled,
  children,
}: {
  legend: string;
  error?: string;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <fieldset disabled={disabled} className="grid gap-1">
      <legend className="mb-1 font-medium text-sm">{legend}</legend>
      {children}
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

function Option({
  type = "radio",
  name,
  label,
  description,
  checked,
  onChange,
}: {
  type?: "radio" | "checkbox";
  name: string;
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-2.5 py-1.5 text-sm lg:min-h-9">
      <input
        type={type}
        name={name}
        className="mt-0.5 size-4 shrink-0 accent-primary"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        {label}
        {description ? <span className="block text-muted-foreground">{description}</span> : null}
      </span>
    </label>
  );
}
