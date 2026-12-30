import type { ProductStock } from "@ticketya/erp-api/schemas/stock";
import type { XlsxCell } from "@ticketya/shared/xlsx";
import type { Column } from "./list";

const quantities = new Intl.NumberFormat("es-PE", { maximumFractionDigits: 4 });

/** A quantity of the API, `"1200.5000"`, as people read it: `1,200.5`. */
export const formatQuantity = (quantity: string) => quantities.format(quantity as Intl.StringNumericLiteral);

export const isNegative = (quantity: string) => Number(quantity) < 0;

export interface Place {
  id: string;
  branchId: string;
  /** With its branch when it has to be told from those of others. */
  name: string;
}

/** Warehouses with a name that identifies them, in the order of their branches. Closed ones too: they may keep stock. */
export function namePlaces(
  branches: readonly { id: string; name: string; active: boolean }[],
  warehouses: readonly { id: string; branchId: string; name: string; active: boolean }[],
  branchId?: string,
): Place[] {
  return branches.flatMap((branch) =>
    warehouses
      .filter((warehouse) => warehouse.branchId === branch.id && (!branchId || branch.id === branchId))
      .map(({ id, name, active }) => ({
        id,
        branchId: branch.id,
        name: `${branchId ? name : `${branch.name}, ${name}`}${active && branch.active ? "" : " (cerrado)"}`,
      })),
  );
}

/** What each place has, in the order of `places`. Those where the product never moved are left out. */
export const quantitiesByPlace = ({ warehouses }: Pick<ProductStock, "warehouses">, places: readonly Place[]) =>
  places.flatMap((place) => {
    const found = warehouses.find(({ warehouseId }) => warehouseId === place.id);
    return found ? [{ ...place, quantity: found.quantity }] : [];
  });

/** One Excel column for each place, so that they can be added and filtered. Empty where the product never was. */
export const placeColumns = (places: readonly Place[]): Column<ProductStock>[] =>
  places.map((place) => ({
    header: place.name,
    excel: (row): XlsxCell => {
      const [found] = quantitiesByPlace(row, [place]);
      return found && { type: "decimal", value: found.quantity };
    },
    width: Math.max(14, place.name.length + 2),
  }));
