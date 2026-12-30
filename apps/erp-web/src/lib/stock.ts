import type { ProductStock, StockMovementsResponse } from "@ticketya/erp-api/schemas/stock";
import type { XlsxCell } from "@ticketya/shared/xlsx";
import type { Column } from "./list";

const quantities = new Intl.NumberFormat("es-PE", { maximumFractionDigits: 4 });

/** A quantity of the API, `"1200.5000"`, as people read it: `1,200.5`. */
export const formatQuantity = (quantity: string) => quantities.format(quantity as Intl.StringNumericLiteral);

/** 4 decimals at most, as whole ten-thousandths: a float would lose digits. */
function toUnits(quantity: string): bigint {
  const [whole = "", decimals = ""] = quantity.replace("-", "").split(".");
  const units = BigInt(whole + decimals.padEnd(4, "0"));
  return quantity.startsWith("-") ? -units : units;
}

/** `a - b`, exact: `"-0.5"`. */
export function subtract(a: string, b: string): string {
  const units = toUnits(a) - toUnits(b);
  const digits = String(units < 0n ? -units : units).padStart(5, "0");
  const decimals = digits.slice(-4).replace(/0+$/, "");
  return `${units < 0n ? "-" : ""}${digits.slice(0, -4)}${decimals && `.${decimals}`}`;
}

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

export const statusOf = ({ active, deletedAt }: Pick<ProductStock["product"], "active" | "deletedAt">) =>
  deletedAt ? "Eliminado" : active ? "Activo" : "Inactivo";

export type Movement = StockMovementsResponse["movements"][number];

const REASONS: Record<Movement["reason"], string> = {
  purchase: "Compra",
  sale_return: "Devolución de cliente",
  transfer_in: "Traslado recibido",
  sale: "Venta",
  purchase_return: "Devolución a proveedor",
  transfer_out: "Traslado enviado",
  adjustment: "Ajuste",
  count: "Conteo",
};

/** `Venta`, or `Anulación: venta` for the one that undoes it. */
export const describeReason = ({ reason, reversesId }: Pick<Movement, "reason" | "reversesId">) =>
  reversesId ? `Anulación: ${REASONS[reason].toLowerCase()}` : REASONS[reason];

const SOURCES: Record<Movement["source"]["type"], string> = {
  purchase: "Compra",
  supplier_credit_note: "Nota de crédito de proveedor",
  sales_document: "Comprobante",
  credit_note: "Nota de crédito",
  despatch_guide: "Guía de remisión",
  sale_note: "Nota de venta",
  transfer: "Traslado",
  adjustment: "Ajuste",
  stock_count: "Conteo",
};
/** Types of document that say more than their source. */
const DOCUMENTS: Partial<Record<string, string>> = { factura: "Factura", boleta: "Boleta" };

/** `Boleta B001-12`, or only what it is when it has no number. */
export function describeSource({ type, document }: Pick<Movement["source"], "type" | "document">): string {
  if (!document) return SOURCES[type];
  return `${DOCUMENTS[document.type] ?? SOURCES[type]} ${[document.series, document.number].filter(Boolean).join("-")}`;
}

/** With its sign also when it came in: `+10`. */
export const formatChange = (quantity: string) => `${isNegative(quantity) ? "" : "+"}${formatQuantity(quantity)}`;

const costs = new Intl.NumberFormat("es-PE", { style: "currency", currency: "PEN", maximumFractionDigits: 7 });

/** Unit cost in soles, which may need more decimals than money. */
export const formatUnitCost = (cost: string) => costs.format(cost as Intl.StringNumericLiteral);

/** It was recorded later than it happened, such as a sale of a register without internet. */
export const wasLate = ({ occurredAt, createdAt }: Pick<Movement, "occurredAt" | "createdAt">) =>
  Date.parse(createdAt) - Date.parse(occurredAt) >= 60_000;
