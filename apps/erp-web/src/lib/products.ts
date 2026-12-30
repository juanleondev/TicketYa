import { COST_ROLES, type CreateProductRequest, type Product } from "@ticketya/erp-api/schemas/products";
import type { Session } from "@ticketya/erp-api/session";
import { parseAmount } from "./amounts";
import { InputError } from "./api";
import { optionalText, text } from "./forms";
import { formatSoles } from "./money";

export const PRODUCTS_PATH = "/inventory/products";
export const PRICES_PATH = `${PRODUCTS_PATH}/prices`;

export const IGV_TYPES: Record<Product["igvType"], string> = {
  taxed: "Gravado",
  exempt: "Exonerado",
  unaffected: "Inafecto",
};

/** As in the API: the owner and the warehouse. */
export const canEditProducts = ({ roles }: Session) => roles.some((role) => role === "owner" || role === "warehouse");
export const canSeeCosts = ({ roles }: Session) => roles.some((role) => COST_ROLES.includes(role));

export const formatPrice = (price: string | null) => (price === null ? "Por acordar" : formatSoles(price));

const costFormats = {
  PEN: new Intl.NumberFormat("es-PE", { style: "currency", currency: "PEN", maximumFractionDigits: 7 }),
  USD: new Intl.NumberFormat("es-PE", { style: "currency", currency: "USD", maximumFractionDigits: 7 }),
};
/** Costs have up to 7 decimals: `"12.5000000"` is S/ 12.50. */
export const formatCost = (cost: string, currency: keyof typeof costFormats) =>
  costFormats[currency].format(cost as Intl.StringNumericLiteral);

/** A price as the API takes it. Empty is null: agreed in each sale. */
export function parsePrice(typed: string): string | null {
  if (typed.trim() === "") return null;
  const price = parseAmount(typed);
  // The API keeps up to 9 digits before the decimals.
  if (price === null || price.length > 12) throw new InputError("Revisa los precios: escríbelos como 1250.50.");
  if (price === "0.00")
    throw new InputError("El precio debe ser mayor que 0. Déjalo vacío si se acuerda en cada venta.");
  return price;
}

/** `"12.5"` as an integer with that many decimals, to compare without floats. */
const scaled = (value: string, decimals: number) => {
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole + fraction.slice(0, decimals).padEnd(decimals, "0"));
};

type Priced = Pick<Product, "igvType" | "listPrice" | "minPrice" | "lastCostPen">;

/**
 * Says when a price does not cover the last cost. Prices have IGV and costs do not. Null when all is
 * well, and also when it cannot be known: without a cost, which not every role gets, or without a rate.
 */
export function costWarning({ igvType, listPrice, minPrice, lastCostPen }: Priced, igvRate?: string): string | null {
  const rate = igvType === "taxed" ? igvRate : "0";
  if (!lastCostPen || rate === undefined) return null;
  const cost = scaled(lastCostPen, 7) * (10_000n + scaled(rate, 2));
  const isBelow = (price: string | null) => price !== null && scaled(price, 7) * 10_000n < cost;
  const which = isBelow(listPrice) ? "El precio de lista" : isBelow(minPrice) ? "El precio mínimo" : null;
  if (!which) return null;
  const withIgv = igvType === "taxed" ? ` más IGV (${rate.replace(/\.?0+$/, "")}%)` : "";
  return `${which} no cubre el último costo, ${formatCost(lastCostPen, "PEN")}${withIgv}.`;
}

/** The fields of the form, as they are saved. */
export type ProductValues = Required<CreateProductRequest>;

export function toValues(product: Product): ProductValues {
  const { name, sku, previousCode, barcode, igvType, listPrice, minPrice, sunatCode } = product;
  return {
    name,
    sku,
    previousCode,
    barcode,
    igvType,
    listPrice,
    minPrice,
    sunatCode,
    unitId: product.unit.id,
    familyId: product.family?.id ?? null,
    groupId: product.group?.id ?? null,
    brandId: product.brand?.id ?? null,
    supplierId: product.supplier?.id ?? null,
  };
}

export function readValues(data: FormData, supplierId: string | null): ProductValues {
  const name = text(data, "name");
  // `required` accepts spaces.
  if (!name) throw new InputError("Escribe la descripción.");
  return {
    name,
    sku: optionalText(data, "sku"),
    previousCode: optionalText(data, "previousCode"),
    barcode: optionalText(data, "barcode"),
    unitId: text(data, "unitId"),
    familyId: optionalText(data, "familyId"),
    groupId: optionalText(data, "groupId"),
    brandId: optionalText(data, "brandId"),
    supplierId,
    igvType: text(data, "igvType") as Product["igvType"],
    listPrice: parsePrice(text(data, "listPrice")),
    minPrice: parsePrice(text(data, "minPrice")),
    sunatCode: optionalText(data, "sunatCode"),
  };
}
