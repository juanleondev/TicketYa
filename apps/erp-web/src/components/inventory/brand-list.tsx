"use client";

import { useBrands } from "@/components/products/queries";
import { useWorkspace } from "@/components/shell/workspace";
import { parseResponse } from "@/lib/api";
import { CatalogPage, CatalogRow, NameDialog } from "./catalog-page";

interface Brand {
  id: string;
  name: string;
}

/** Without `brand`, a new one. */
function BrandDialog({ brand, onClose }: { brand?: Brand; onClose: () => void }) {
  const { api } = useWorkspace();
  return (
    <NameDialog
      title={brand ? "Editar marca" : "Agregar marca"}
      submitLabel={brand ? "Guardar cambios" : "Agregar marca"}
      defaultName={brand?.name}
      onClose={onClose}
      save={async (name, { options, unsure }) => {
        const json = { name };
        if (!brand) return parseResponse(api.brands.$post({ json }, options));
        return name === brand.name && !unsure
          ? null
          : parseResponse(api.brands[":id"].$patch({ param: { id: brand.id }, json }));
      }}
    />
  );
}

export function BrandList() {
  const { api } = useWorkspace();
  const brands = useBrands();
  return (
    <CatalogPage
      title="Marcas"
      description="De lo que compras y vendes. Sirven para buscar y filtrar tus productos."
      addLabel="Agregar marca"
      addDialog={(onClose) => <BrandDialog onClose={onClose} />}
      queries={[brands]}
      isEmpty={brands.data?.length === 0}
      empty={{ title: "Todavía no hay marcas", description: "Agrégalas y elígelas al registrar tus productos." }}
      search="Buscar una marca"
    >
      {({ canEdit, open, confirm, matches }) => {
        const found = brands.data?.filter(({ name }) => matches(name)) ?? [];
        return found.length === 0 ? null : (
          <ul aria-label="Marcas" className="divide-y rounded-xl border bg-card">
            {found.map((brand) => (
              <CatalogRow
                key={brand.id}
                name={brand.name}
                canEdit={canEdit}
                onEdit={() => open((onClose) => <BrandDialog brand={brand} onClose={onClose} />)}
                onDelete={() =>
                  confirm({
                    title: `Eliminar ${brand.name}`,
                    description: "Ya no podrás elegirla en tus productos. Solo se elimina si ningún producto la tiene.",
                    label: "Eliminar marca",
                    destructive: true,
                    run: (options) => parseResponse(api.brands[":id"].$delete({ param: { id: brand.id } }, options)),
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
