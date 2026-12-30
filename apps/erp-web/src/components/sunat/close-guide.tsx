import { useState } from "react";
import { FormDialog } from "@/components/form/fields";
import { useSave } from "@/components/form/save-dialog";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { InputError, parseResponse } from "@/lib/api";
import {
  asksGuideGoods,
  type ClosableGuide,
  checkGuideClosing,
  closingsOfGuide,
  GUIDE_CLOSINGS,
  type GuideClosingTyped,
  goodsOfGuide,
  portalOf,
} from "@/lib/close-guide";
import { useSaveKey } from "@/lib/save-key";
import { Option, Options, Reason, WhenBack } from "./closing-fields";

const GOODS = {
  never_left: "No, nunca salieron",
  returned: "Sí, y ya volvieron",
  outside: "Sí, y siguen afuera",
};

type Guide = ClosableGuide & { id: string };

/** For the owner: voids or closes a guide. Nothing when the guide cannot be closed. */
export function CloseGuide({ guide, name }: { guide: Guide; name: string }) {
  // As it was when it opened: the screen reads it again behind.
  const [closing, setClosing] = useState<Guide | null>(null);
  const verb = guide.status === "accepted" ? "Anular" : "Cerrar";
  return (
    <>
      {closingsOfGuide(guide).length > 0 ? (
        <Button
          variant="outline"
          className="h-11 w-fit lg:h-8"
          aria-label={`${verb} la guía ${name}`}
          onClick={() => setClosing(guide)}
        >
          {verb}
        </Button>
      ) : null}
      {closing ? <CloseGuideDialog guide={closing} name={name} onClose={() => setClosing(null)} /> : null}
    </>
  );
}

function CloseGuideDialog({ guide, name, onClose }: { guide: Guide; name: string; onClose: () => void }) {
  const { api } = useWorkspace();
  const saveKey = useSaveKey();
  const voids = guide.status === "accepted";
  const options = closingsOfGuide(guide);
  const [typed, setTyped] = useState<GuideClosingTyped>({
    as: voids ? "voided" : "",
    reason: "",
    checkedInSunat: false,
    goods: "",
    back: null,
  });
  const [checked, setChecked] = useState(false);
  const change = (values: Partial<GuideClosingTyped>) => setTyped((current) => ({ ...current, ...values }));
  const { errors, request } = checkGuideClosing(typed, guide);
  const shown = checked ? errors : {};
  const save = useSave(async () => {
    setChecked(true);
    if (!request) throw new InputError("Revisa lo que está marcado.");
    await parseResponse(
      api["despatch-guides"][":id"].close.$post({ param: { id: guide.id }, json: request }, saveKey(request)),
    );
  }, onClose);
  const { as, goods } = typed;
  const portal = portalOf(guide);
  return (
    <FormDialog
      destructive
      title={`${voids ? "Anular" : "Cerrar"} la guía ${name}`}
      description={
        voids
          ? "Primero anúlala en el portal de SUNAT, antes de que salgan los productos. Aquí queda registrada, y esto no se puede deshacer."
          : "Ya no se enviará a SUNAT. No se borra, y esto no se puede deshacer."
      }
      submitLabel={voids ? "Anular guía" : "Cerrar guía"}
      {...save}
    >
      {voids ? null : (
        <Options legend="¿Qué pasó?" error={shown.as} disabled={save.pending}>
          {options.map((option) => (
            <Option
              key={option}
              name="as"
              {...GUIDE_CLOSINGS[option]}
              checked={as === option}
              // An answer about the goods that no longer fits must not stay.
              onChange={() =>
                change({ as: option, ...(goods && !goodsOfGuide(option).includes(goods) && { goods: "", back: null }) })
              }
            />
          ))}
        </Options>
      )}
      {portal ? (
        <Options legend="En el portal de SUNAT" error={shown.checkedInSunat} disabled={save.pending}>
          <Option
            type="checkbox"
            name="checkedInSunat"
            {...(voids
              ? { label: "Ya anulé esta guía en el portal" }
              : {
                  label: "Busqué este número en el portal",
                  description:
                    guide.status === "conflict"
                      ? "Y miré de quién es la guía que aparece."
                      : portal === "may"
                        ? "Y no aparece. Hace falta si SUNAT pudo recibirla."
                        : "Y no aparece.",
                })}
            checked={typed.checkedInSunat}
            onChange={(checkedInSunat) => change({ checkedInSunat })}
          />
        </Options>
      ) : null}
      {as && asksGuideGoods(as, guide) ? (
        <>
          <Options legend="¿Los productos salieron del almacén?" error={shown.goods} disabled={save.pending}>
            {goodsOfGuide(as).map((option) => (
              <Option
                key={option}
                name="goods"
                label={GOODS[option]}
                checked={goods === option}
                onChange={() => change({ goods: option })}
              />
            ))}
          </Options>
          {goods === "returned" ? (
            <WhenBack
              back={typed.back}
              error={shown.back}
              pending={save.pending}
              onChange={(back) => change({ back })}
            />
          ) : null}
          <p className="text-muted-foreground text-sm">
            Lo que esta guía descontó vuelve al stock.
            {as === "superseded"
              ? " La otra guía lo descuenta de nuevo: si todavía no la emitiste, hazlo enseguida."
              : null}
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
