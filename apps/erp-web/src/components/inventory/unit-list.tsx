"use client";

import { SUNAT_UNITS, type UnitResponse } from "@ticketya/erp-api/schemas/product-catalogs";
import { Field } from "@/components/form/fields";
import { useUnits } from "@/components/products/queries";
import { useWorkspace } from "@/components/shell/workspace";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { parseResponse } from "@/lib/api";
import { changesFrom, text } from "@/lib/forms";
import { CatalogPage, CatalogRow, NameDialog } from "./catalog-page";

type Unit = UnitResponse["unit"];
type SunatCode = keyof typeof SUNAT_UNITS;

/** "KGM · Kilogramo". A code that is not in the list is shown as it is. */
const describeCode = (code: string) => {
  const name = (SUNAT_UNITS as Record<string, string>)[code];
  return name ? `${code} · ${name}` : code;
};
const CODES = (Object.keys(SUNAT_UNITS) as SunatCode[]).map((code) => ({ code, label: describeCode(code) }));

/** Without `unit`, a new one. */
function UnitDialog({ unit, onClose }: { unit?: Unit; onClose: () => void }) {
  const { api } = useWorkspace();
  return (
    <NameDialog
      title={unit ? "Editar unidad" : "Agregar unidad"}
      submitLabel={unit ? "Guardar cambios" : "Agregar unidad"}
      defaultName={unit?.name}
      maxLength={32}
      onClose={onClose}
      save={async (name, { options, unsure }, data) => {
        const values = { name, sunatCode: text(data, "sunatCode") as SunatCode };
        if (!unit) return parseResponse(api.units.$post({ json: values }, options));
        const before = { name: unit.name, sunatCode: unit.sunatCode as SunatCode };
        const json = unsure ? values : changesFrom<typeof values>(before, values);
        return json ? parseResponse(api.units[":id"].$patch({ param: { id: unit.id }, json })) : null;
      }}
    >
      {(pending) => (
        <Field label="Código SUNAT" htmlFor="sunatCode" hint="Es la medida que va en tus comprobantes.">
          <NativeSelect
            id="sunatCode"
            name="sunatCode"
            className="h-11 w-full lg:h-9"
            defaultValue={unit?.sunatCode ?? ""}
            required
            disabled={pending}
          >
            <NativeSelectOption value="">Elige uno</NativeSelectOption>
            {CODES.map(({ code, label }) => (
              <NativeSelectOption key={code} value={code}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      )}
    </NameDialog>
  );
}

export function UnitList() {
  const { api } = useWorkspace();
  const units = useUnits();
  return (
    <CatalogPage
      title="Unidades"
      description="Cómo cuentas cada producto, con el código que pide SUNAT."
      addLabel="Agregar unidad"
      addDialog={(onClose) => <UnitDialog onClose={onClose} />}
      queries={[units]}
      isEmpty={units.data?.length === 0}
      empty={{ title: "Todavía no hay unidades", description: "Cada producto necesita una." }}
      search="Buscar una unidad"
    >
      {({ canEdit, open, confirm, matches }) => {
        const found = units.data?.filter((unit) => matches(`${unit.name} ${describeCode(unit.sunatCode)}`)) ?? [];
        return found.length === 0 ? null : (
          <ul aria-label="Unidades" className="divide-y rounded-xl border bg-card">
            {found.map((unit) => (
              <CatalogRow
                key={unit.id}
                name={unit.name}
                detail={describeCode(unit.sunatCode)}
                canEdit={canEdit}
                onEdit={() => open((onClose) => <UnitDialog unit={unit} onClose={onClose} />)}
                onDelete={() =>
                  confirm({
                    title: `Eliminar ${unit.name}`,
                    description: "Ya no podrás elegirla en tus productos. Solo se elimina si ningún producto la usa.",
                    label: "Eliminar unidad",
                    destructive: true,
                    run: (options) => parseResponse(api.units[":id"].$delete({ param: { id: unit.id } }, options)),
                  })
                }
              />
            ))}
          </ul>
        );
      }}
    </CatalogPage>
  );
}
