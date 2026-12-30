import type { ChangePricesRequest, Product } from "@ticketya/erp-api/schemas/products";
import { decimal, toAmount } from "@ticketya/erp-db/decimal";
import { parseAmount } from "./amounts";
import { InputError } from "./api";

/** What the new prices are a multiple of, in soles. */
export const ROUNDINGS = [
  { id: "0.01", name: "Al céntimo" },
  { id: "0.10", name: "A 10 céntimos" },
  { id: "0.50", name: "A 50 céntimos" },
  { id: "1.00", name: "Al sol" },
];

export interface PriceRule {
  /** Of the current price: `"105"` raises it 5%. */
  percentage: string;
  rounding: string;
}

const MAX_RAISE = "1000";

/** From what the form has. Throws an `InputError` if it is not a percentage that makes sense. */
export function parsePriceRule(direction: string, typed: string, rounding: string): PriceRule {
  const change = parseAmount(typed);
  if (change === null || change === "0.00") throw new InputError("Escribe el porcentaje, por ejemplo 5 o 2.5.");
  const lowers = direction === "down";
  if (lowers && decimal(change).gte("100")) throw new InputError("Los precios se pueden bajar menos de 100%.");
  if (!lowers && decimal(change).gt(MAX_RAISE))
    throw new InputError(`Los precios se pueden subir hasta ${MAX_RAISE}%.`);
  return { percentage: decimal("100")[lowers ? "minus" : "plus"](decimal(change)).toFixed(), rounding };
}

/** Rounding never moves a price the other way: to the nearest sol, 5% more than 1.40 would be 1.00. */
function newPrice(price: string | null, { percentage, rounding }: PriceRule): string | null {
  if (!price) return null;
  const step = decimal(rounding);
  const after = decimal(price).times(decimal(percentage)).div("100").div(step).round(0).times(step);
  const raises = decimal(percentage).gt("100");
  return raises === after.gt(decimal(price)) ? toAmount(after) : price;
}

/** The API takes prices over 0, of up to 9 digits before the decimals. */
const isPrice = (price: string | null) => price === null || (price !== "0.00" && price.length <= 12);

export type PriceChange = ChangePricesRequest["products"][number] & { product: Product };

export interface PricePreview {
  changes: PriceChange[];
  /** Without prices: they are agreed in each sale. */
  unpriced: Product[];
  /** The rounding leaves them as they were, or would move them the other way. */
  same: Product[];
  /** They would be 0, or too large. */
  impossible: Product[];
}

/** The minimum price moves with the list price, so it never ends above it: both are rounded in the same way. */
export function previewPrices(products: readonly Product[], rule: PriceRule): PricePreview {
  const preview: PricePreview = { changes: [], unpriced: [], same: [], impossible: [] };
  for (const product of products) {
    const before = { listPrice: product.listPrice, minPrice: product.minPrice };
    const after = { listPrice: newPrice(before.listPrice, rule), minPrice: newPrice(before.minPrice, rule) };
    if (!before.listPrice && !before.minPrice) preview.unpriced.push(product);
    else if (!isPrice(after.listPrice) || !isPrice(after.minPrice)) preview.impossible.push(product);
    else if (after.listPrice === before.listPrice && after.minPrice === before.minPrice) preview.same.push(product);
    else preview.changes.push({ id: product.id, before, after, product });
  }
  return preview;
}
