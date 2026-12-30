import type { Product } from "@ticketya/erp-api/schemas/products";
import {
  IGV_TOLERANCE,
  type Purchase,
  purchaseAmounts,
  type SavePurchaseRequest,
  savePurchaseRequestSchema,
} from "@ticketya/erp-api/schemas/purchases";
import { decimal, toAmount } from "@ticketya/erp-db/decimal";
import type { PaymentMethodKind } from "@ticketya/shared";
import { type AmountKind, parseAmount } from "./amounts";
import { formatCost } from "./products";

type IgvType = Product["igvType"];
export type LineProduct = Pick<Product, "id" | "code" | "name" | "igvType" | "lastCostPen" | "lastCostUsd"> & {
  unit: { name: string };
};

export interface FormLine {
  key: string;
  product: LineProduct;
  quantity: string;
  unitCost: string;
  /** Null: the one of the product, or none in a document without tax value. */
  igvType: IgvType | null;
}

/** What is on the screen, as text. Empty is what was not typed. */
export interface PurchaseValues {
  documentType: Purchase["documentType"];
  series: string;
  number: string;
  issueDate: string;
  receivedDate: string;
  paymentTermDays: string;
  /** How a cash purchase was paid, or that it was not yet. A draft does not keep it. */
  payment: PaymentMethodKind | "unpaid" | "";
  reference: string;
  currency: Purchase["currency"];
  exchangeRate: string;
  discount: string;
  /** The one printed on the document, when it is not the calculated one. */
  igv: string;
  lines: FormLine[];
}

export const EMPTY_PURCHASE: PurchaseValues = {
  documentType: "factura",
  series: "",
  number: "",
  issueDate: "",
  receivedDate: "",
  paymentTermDays: "0",
  payment: "",
  reference: "",
  currency: "PEN",
  exchangeRate: "",
  discount: "",
  igv: "",
  lines: [],
};

export const newLine = (product: LineProduct): FormLine => ({
  key: crypto.randomUUID(),
  product,
  quantity: "",
  unitCost: "",
  igvType: null,
});

/** Without the zeros the database adds: `"10.0000"` is 10. */
const plain = (value: string | null) => (value?.includes(".") ? value.replace(/\.?0+$/, "") : (value ?? ""));

/** A draft, to go on with it. `products` has every one of its lines. */
export function valuesOfDraft(draft: Purchase, products: ReadonlyMap<string, LineProduct>): PurchaseValues {
  return {
    documentType: draft.documentType,
    series: draft.series ?? "",
    number: draft.number ?? "",
    issueDate: draft.issueDate ?? "",
    receivedDate: draft.receivedDate ?? "",
    paymentTermDays: String(draft.paymentTermDays),
    payment: "",
    reference: "",
    currency: draft.currency,
    exchangeRate: plain(draft.exchangeRate),
    discount: Number(draft.discount) > 0 ? draft.discount : "",
    igv: draft.igv ?? "",
    lines: draft.lines.flatMap(({ id, productId, quantity, unitCost, igvType }) => {
      const product = products.get(productId);
      return product ? [{ key: id, product, quantity: plain(quantity), unitCost: plain(unitCost), igvType }] : [];
    }),
  };
}

/** What was written with the symbol of a currency is read again in the new one. */
export function changeCurrency(values: PurchaseValues, currency: PurchaseValues["currency"]): PurchaseValues {
  const read = (text: string, kind: AmountKind) => parseAmount(text, kind, currency) ?? text;
  return {
    ...values,
    currency,
    discount: read(values.discount, "amount"),
    igv: read(values.igv, "amount"),
    lines: values.lines.map((line) => ({ ...line, unitCost: read(line.unitCost, "price") })),
  };
}

/** The same rule as the API: a paper without tax value charges no IGV. */
export const igvTypeOf = ({ igvType, product }: FormLine, documentType: Purchase["documentType"]): IgvType =>
  igvType ?? (documentType === "other" ? "unaffected" : product.igvType);

const isNumber = (text: string) => /^\d+(\.\d+)?$/.test(text);

/** The totals of what can be read so far. `igvRate` in percent. Null `igv` when the rate is not known yet. */
export function totalsOf({ lines, discount, documentType, igv }: PurchaseValues, igvRate: string | undefined) {
  const readable = lines
    .filter(({ quantity, unitCost }) => isNumber(quantity) && isNumber(unitCost))
    .map((line) => ({ ...line, igvType: igvTypeOf(line, documentType) }));
  const amounts = purchaseAmounts(readable, isNumber(discount) ? discount : "0", igvRate ?? "0");
  const needsRate = readable.some(({ igvType }) => igvType === "taxed");
  const known = igvRate !== undefined || !needsRate;
  const printed = isNumber(igv) ? toAmount(igv) : null;
  return {
    gross: toAmount(amounts.gross),
    base: amounts.base,
    /** What we calculate, and the one that counts. */
    calculatedIgv: known ? amounts.igv : null,
    igv: known ? (printed ?? amounts.igv) : null,
    total: known ? toAmount(decimal(amounts.base).plus(decimal(printed ?? amounts.igv))) : null,
    /** The part of each cost that is paid after the discount. */
    paid: amounts.gross.eq("0") ? 1 : Number(amounts.gross.minus(amounts.less).div(amounts.gross).toFixed(12)),
  };
}

/** From this difference with the last cost, it may be a mistake. */
const BIG_CHANGE = 0.2;

/**
 * Says when a cost is far from the last one of the product, both without IGV and after the discount. In
 * dollars it is compared in dollars when it can be, so that the exchange rate does not count. Null when it
 * is close, and when it cannot be known: not every role gets the last cost.
 */
export function costChange(
  { product, unitCost }: FormLine,
  { currency, rate, paid }: { currency: Purchase["currency"]; rate: string | null; paid: number },
): string | null {
  const inDollars = currency === "USD" && Boolean(product.lastCostUsd);
  const last = inDollars ? product.lastCostUsd : product.lastCostPen;
  const factor = currency === "PEN" || inDollars ? 1 : Number(rate);
  if (!last || !Number(last) || !isNumber(unitCost) || !Number(unitCost) || !factor) return null;
  // In tenths of a percent: 2.40 over 2.00 is 20%, not 19.99…%.
  const change = Math.round(((Number(unitCost) * paid * factor) / Number(last) - 1) * 1000) / 1000;
  if (Math.abs(change) < BIG_CHANGE) return null;
  const percent = `${Math.round(Math.abs(change) * 100).toLocaleString("en-US")}%`;
  return `${change > 0 ? "Subió" : "Bajó"} ${percent}: el último costo fue ${formatCost(last, inDollars ? "USD" : "PEN")}.`;
}

/** Messages by field. Those of a line start with its key: `<key>.quantity`. */
export type PurchaseErrors = Record<string, string>;

const MESSAGES: Record<string, string> = {
  warehouseId: "Elige el almacén.",
  supplierId: "Elige el proveedor.",
  series: "Escribe la serie, como F001.",
  number: "Escribe el número.",
  issueDate: "Escribe la fecha como dd/mm/aaaa.",
  receivedDate: "Escribe la fecha como dd/mm/aaaa.",
  paymentTermDays: "Escribe los días, de 0 a 365.",
  payment: "Elige cómo la pagaste.",
  exchangeRate: "Escríbelo en soles por dólar, así: 3.752.",
  discount: "Escríbelo así: 1250.50.",
  igv: "Escríbelo así: 1250.50.",
  quantity: "Escribe la cantidad.",
  unitCost: "Escribe el costo.",
};

/** Only a cash purchase says how it was paid. */
export const isCash = ({ paymentTermDays }: Pick<PurchaseValues, "paymentTermDays">) =>
  /^0+$/.test(paymentTermDays.trim());

const orNull = (text: string) => text.trim() || null;

/** What to send, or what is wrong. */
export function checkPurchase(
  values: PurchaseValues,
  {
    draft,
    supplierId,
    warehouseId,
    today,
    igvRate,
  }: { draft: boolean; supplierId: string | null; warehouseId: string; today: string; igvRate: string | undefined },
): { request: SavePurchaseRequest | null; errors: PurchaseErrors } {
  const { lines, currency } = values;
  const errors: PurchaseErrors = {};
  const method = !draft && isCash(values) && values.payment !== "unpaid" ? values.payment : "";
  const parsed = savePurchaseRequestSchema.safeParse({
    draft,
    warehouseId,
    supplierId,
    documentType: values.documentType,
    series: orNull(values.series),
    number: orNull(values.number),
    issueDate: orNull(values.issueDate),
    receivedDate: orNull(values.receivedDate),
    paymentTermDays: /^\d+$/.test(values.paymentTermDays.trim()) ? Number(values.paymentTermDays) : null,
    // Hidden for cash, though it was typed for another method.
    payment: method ? { method, reference: method === "cash" ? null : orNull(values.reference) } : null,
    currency,
    // A comma is a decimal point: a rate goes from 1 to 20.
    exchangeRate: currency === "USD" ? orNull(values.exchangeRate.replace(",", ".")) : null,
    discount: orNull(values.discount) ?? "0",
    igv: orNull(values.igv),
    lines: lines.map((line) => ({
      productId: line.product.id,
      quantity: line.quantity,
      unitCost: orNull(line.unitCost),
      // A draft follows the product and the document. What is registered is what was on the screen.
      igvType: draft ? line.igvType : igvTypeOf(line, values.documentType),
    })),
  });
  for (const { path } of parsed.error?.issues ?? []) {
    const [field, index, column] = path.map(String);
    const line = field === "lines" && index ? lines[Number(index)] : undefined;
    if (line && column) errors[`${line.key}.${column}`] ??= MESSAGES[column] ?? "Revisa este dato.";
    else if (field === "lines") errors.lines ??= lines.length > 300 ? "Hasta 300 productos." : "Agrega un producto.";
    else if (field) errors[field] ??= MESSAGES[field] ?? "Revisa este dato.";
  }
  if (!draft) {
    // The schema only gets to what is missing once the rest is right.
    const missing = (key: string, message = MESSAGES[key]) => {
      errors[key] ??= message ?? "Revisa este dato.";
    };
    if (!supplierId) missing("supplierId");
    if (!values.series.trim() && values.documentType !== "other") missing("series");
    if (!values.number.trim()) missing("number");
    if (!values.issueDate) missing("issueDate");
    if (isCash(values) && !values.payment) missing("payment");
    if (lines.length === 0) missing("lines", "Agrega un producto.");
    for (const { key, unitCost } of lines) if (!unitCost) missing(`${key}.unitCost`, MESSAGES.unitCost);
    for (const field of ["issueDate", "receivedDate"] as const) {
      if (!errors[field] && values[field] > today) errors[field] = "No puede ser futura.";
    }
    const { base, calculatedIgv } = totalsOf(values, igvRate);
    if (!errors.discount && base.startsWith("-")) errors.discount = "Es mayor que el importe de los productos.";
    if (!errors.igv && values.igv && calculatedIgv) {
      const difference = decimal(values.igv).minus(decimal(calculatedIgv)).abs();
      if (difference.gt(decimal(IGV_TOLERANCE))) {
        errors.igv = `No coincide con el calculado, ${calculatedIgv}. Revisa cantidades y costos.`;
      }
    }
  }
  return { request: (Object.keys(errors).length === 0 && parsed.data) || null, errors };
}
