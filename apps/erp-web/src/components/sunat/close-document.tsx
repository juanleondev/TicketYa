import type { AttentionDocument } from "@ticketya/erp-api/schemas/sunat-attention";
import { useState } from "react";
import { FormDialog } from "@/components/form/fields";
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
import { Option, Options, Reason, WhenBack } from "./closing-fields";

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
            <WhenBack
              back={back}
              error={shown.back}
              pending={save.pending}
              onChange={(value) => change({ back: value })}
            />
          ) : null}
          <p className="text-muted-foreground text-sm">
            El stock y la deuda de esta venta se devuelven, y lo que el cliente pagó queda por devolver.
            {needsAnother(typed, document) ? " Si todavía no emitiste el nuevo comprobante, hazlo enseguida." : null}
          </p>
        </>
      ) : null}
      <Reason
        value={typed.reason}
        error={shown.reason}
        pending={save.pending}
        onChange={(reason) => change({ reason })}
      />
    </FormDialog>
  );
}
