"use client";

import type { FamilyResponse, GroupResponse } from "@ticketya/erp-api/schemas/product-catalogs";
import { Section } from "@/components/form/fields";
import { RowButton } from "@/components/list/rows";
import { useFamilies, useGroups } from "@/components/products/queries";
import { useWorkspace } from "@/components/shell/workspace";
import { parseResponse } from "@/lib/api";
import { CatalogPage, CatalogRow, type CatalogTools, NameDialog } from "./catalog-page";

type Family = FamilyResponse["family"];
type Group = GroupResponse["group"];

/** Without `family`, a new one. */
function FamilyDialog({ family, onClose }: { family?: Family; onClose: () => void }) {
  const { api } = useWorkspace();
  return (
    <NameDialog
      title={family ? "Editar familia" : "Agregar familia"}
      submitLabel={family ? "Guardar cambios" : "Agregar familia"}
      defaultName={family?.name}
      onClose={onClose}
      save={async (name, { options, unsure }) => {
        const json = { name };
        if (!family) return parseResponse(api["product-families"].$post({ json }, options));
        if (name === family.name && !unsure) return null;
        return parseResponse(api["product-families"][":id"].$patch({ param: { id: family.id }, json }));
      }}
    />
  );
}

/** Without `group`, a new one of the family. */
function GroupDialog({ family, group, onClose }: { family: Family; group?: Group; onClose: () => void }) {
  const { api } = useWorkspace();
  return (
    <NameDialog
      title={group ? "Editar grupo" : `Agregar grupo a ${family.name}`}
      submitLabel={group ? "Guardar cambios" : "Agregar grupo"}
      defaultName={group?.name}
      onClose={onClose}
      save={async (name, { options, unsure }) => {
        if (!group) {
          const json = { familyId: family.id, name };
          return parseResponse(api["product-groups"].$post({ json }, options));
        }
        if (name === group.name && !unsure) return null;
        return parseResponse(api["product-groups"][":id"].$patch({ param: { id: group.id }, json: { name } }));
      }}
    />
  );
}

export function FamilyList() {
  const families = useFamilies();
  const groups = useGroups();
  return (
    <CatalogPage
      title="Familias y grupos"
      description="Ordenan tus productos: una familia como Rodamientos, y dentro grupos como De bolas."
      addLabel="Agregar familia"
      addDialog={(onClose) => <FamilyDialog onClose={onClose} />}
      queries={[families, groups]}
      isEmpty={families.data?.length === 0}
      empty={{ title: "Todavía no hay familias", description: "Agrégalas y elígelas al registrar tus productos." }}
      search="Buscar una familia o un grupo"
    >
      {(tools) => {
        const found = (families.data ?? []).flatMap((family) => {
          const all = groups.data?.filter(({ familyId }) => familyId === family.id) ?? [];
          // By the name of the family, with all its groups.
          const shown = tools.matches(family.name)
            ? all
            : all.filter(({ name }) => tools.matches(`${family.name} ${name}`));
          return shown.length > 0 || tools.matches(family.name) ? [{ family, groups: shown }] : [];
        });
        return found.length === 0
          ? null
          : found.map((row) => <FamilySection key={row.family.id} {...row} tools={tools} />);
      }}
    </CatalogPage>
  );
}

function FamilySection({
  family,
  groups,
  tools: { canEdit, open, add, confirm },
}: {
  family: Family;
  groups: Group[];
  tools: CatalogTools;
}) {
  const { api } = useWorkspace();
  return (
    <Section
      title={family.name}
      actions={
        canEdit ? (
          <div className="flex flex-wrap gap-1">
            <RowButton
              name={family.name}
              onClick={() => add((onClose) => <GroupDialog family={family} onClose={onClose} />)}
            >
              Agregar grupo
            </RowButton>
            <RowButton
              name={family.name}
              onClick={() => open((onClose) => <FamilyDialog family={family} onClose={onClose} />)}
            >
              Editar
            </RowButton>
            <RowButton
              name={family.name}
              onClick={() =>
                confirm({
                  title: `Eliminar ${family.name}`,
                  description:
                    "Ya no podrás elegirla en tus productos. Solo se elimina si no tiene grupos ni productos.",
                  label: "Eliminar familia",
                  destructive: true,
                  run: (options) =>
                    parseResponse(api["product-families"][":id"].$delete({ param: { id: family.id } }, options)),
                })
              }
            >
              Eliminar
            </RowButton>
          </div>
        ) : null
      }
    >
      {groups.length === 0 ? (
        <p className="text-muted-foreground text-sm">Todavía no tiene grupos.</p>
      ) : (
        <ul aria-label={`Grupos de ${family.name}`} className="divide-y rounded-lg border">
          {groups.map((group) => (
            <CatalogRow
              key={group.id}
              name={group.name}
              canEdit={canEdit}
              onEdit={() => open((onClose) => <GroupDialog family={family} group={group} onClose={onClose} />)}
              onDelete={() =>
                confirm({
                  title: `Eliminar ${group.name}`,
                  description: "Ya no podrás elegirlo en tus productos. Solo se elimina si ningún producto lo tiene.",
                  label: "Eliminar grupo",
                  destructive: true,
                  run: (options) =>
                    parseResponse(api["product-groups"][":id"].$delete({ param: { id: group.id } }, options)),
                })
              }
            />
          ))}
        </ul>
      )}
    </Section>
  );
}
