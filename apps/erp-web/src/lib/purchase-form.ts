import type { Product } from "@ticketya/erp-api/schemas/products";
import {
  IGV_TOLERANCE,
  type Purchase,
  purchaseAmounts,
  type SavePurchaseRequest,
  savePurchaseRequestSchema,
} from "@ticketya/erp-api/schemas/purchases";
import { decimal, sum, toAmount } from "@ticketya/erp-db/decimal";
import type { PaymentMethodKind } from "@ticketya/shared";
import { type AmountKind, parseAmount } from "./amounts";
import { formatWithIgv, withIgv, withoutIgv } from "./igv";

type IgvType = Product["igvType"];
export type LineProduct = Pick<
  Product,
  "id" | "code" | "name" | "igvType" | "lastCostPen" | "lastCostUsd" | "lastCostIgvRate"
> & {
  unit: { name: string };
};

export interface FormLine {
  key: string;
  product: LineProduct;
  quantity: string;
  /** With IGV, as everything on the screen. The API takes it without it. */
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
  /** With IGV. */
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
  const values: PurchaseValues = {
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
    discount: "",
    igv: "",
    lines: draft.lines.flatMap(({ id, productId, quantity, unitCost, igvType, igvRate }) => {
      const product = products.get(productId);
      const cost = unitCost && withIgv(unitCost, igvRate);
      return product ? [{ key: id, product, quantity: plain(quantity), unitCost: plain(cost), igvType }] : [];
    }),
  };
  const igvRate = draft.lines.find((line) => Number(line.igvRate) > 0)?.igvRate ?? "0";
  const discount = discountWithIgv(draft);
  // Kept without IGV and in céntimos, it may come back a céntimo away from what was typed. The IGV says which one.
  const typed = ["0", "0.01", "-0.01"].map((less) => {
    const one = decimal(discount).minus(decimal(less));
    return { ...values, discount: one.gt("0") ? toAmount(one) : "" };
  });
  const same = typed.find((one) => {
    const totals = totalsOf(one, igvRate);
    return (
      toAmount(totals.netDiscount) === toAmount(draft.discount) && totals.calculatedIgv === (draft.igv ?? totals.apiIgv)
    );
  });
  return same ?? { ...values, discount: Number(discount) > 0 ? discount : "", igv: draft.igv ?? "" };
}

/** The discount of a purchase, which the API keeps without IGV: what its products cost and is not in the total. */
export function discountWithIgv({ discount, total, lines }: Pick<Purchase, "discount" | "total" | "lines">): string {
  if (Number(discount) === 0) return "0.00";
  const amountOf = (rateOf: (line: Purchase["lines"][number]) => string) =>
    sum(lines.map((line) => decimal(line.quantity).times(decimal(withIgv(line.unitCost ?? "0", rateOf(line))))));
  const gross = amountOf(({ igvRate }) => igvRate);
  if (total) return toAmount(gross.minus(decimal(total)));
  const net = amountOf(() => "0");
  return toAmount(net.eq("0") ? discount : decimal(discount).times(gross).div(net));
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

/** What can be read so far, as the API takes it: without IGV. Without a rate, nothing pays it yet. */
function netOf({ lines, discount, documentType }: PurchaseValues, igvRate = "0") {
  const readable = lines
    .filter(({ quantity, unitCost }) => isNumber(quantity) && isNumber(unitCost))
    .map(({ quantity, unitCost, ...line }) => {
      const igvType = igvTypeOf({ quantity, unitCost, ...line }, documentType);
      const net = withoutIgv(unitCost, igvType === "taxed" ? igvRate : "0");
      return { quantity, igvType, unitCost: net, withIgv: unitCost };
    });
  const amountOf = (cost: "unitCost" | "withIgv") =>
    sum(readable.map((line) => decimal(line.quantity).times(decimal(line[cost]))));
  const gross = amountOf("withIgv");
  const less = decimal(isNumber(discount) ? discount : "0");
  return { readable, gross, less, netDiscount: withoutTax() };

  /** Shared among the lines by their amount, so it takes the same part of all without IGV as with it. */
  function withoutTax(): string {
    if (gross.eq("0") || less.eq("0")) return toAmount(less);
    const net = amountOf("unitCost");
    // From the base it leaves: rounded on its own, the base could be a céntimo away from the one of the document.
    const base = toAmount(net.times(gross.minus(less)).div(gross));
    const discount = toAmount(net.minus(decimal(base)));
    return discount.startsWith("-") ? "0.00" : discount;
  }
}

/**
 * The totals of what can be read so far, with IGV. `igvRate` in percent. Null `igv` when the rate is not known
 * yet. The total is exactly what the costs add up to; its IGV is what is left of it after the base, so it may
 * be a céntimo away from the one the API calculates from the base.
 */
export function totalsOf(values: PurchaseValues, igvRate: string | undefined) {
  const { readable, gross, less, netDiscount } = netOf(values, igvRate);
  const { base, igv: apiIgv } = purchaseAmounts(readable, netDiscount, igvRate ?? "0");
  const known = igvRate !== undefined || !readable.some(({ igvType }) => igvType === "taxed");
  const total = toAmount(gross.minus(less));
  const left = decimal(total).minus(decimal(base));
  // Only with a huge quantity is it further than what the API takes.
  const isClose = left.gte("0") && left.minus(decimal(apiIgv)).abs().lte(decimal(IGV_TOLERANCE));
  const calculatedIgv = isClose ? toAmount(left) : apiIgv;
  const printed = isNumber(values.igv) ? toAmount(values.igv) : null;
  return {
    gross: toAmount(gross),
    netDiscount,
    apiIgv,
    /** What we calculate, and the one that counts. */
    calculatedIgv: known ? calculatedIgv : null,
    igv: known ? (printed ?? calculatedIgv) : null,
    total: known ? toAmount(decimal(base).plus(decimal(printed ?? calculatedIgv))) : total,
    /** The part of each cost that is paid after the discount. */
    paid: gross.eq("0") ? 1 : Number(gross.minus(less).div(gross).toFixed(12)),
  };
}

/** From this difference with the last cost, it may be a mistake. */
const BIG_CHANGE = 0.2;

/**
 * Says when a cost is far from the last one of the product, both with IGV and after the discount. In
 * dollars it is compared in dollars when it can be, so that the exchange rate does not count. Null when it
 * is close, and when it cannot be known: not every role gets the last cost.
 */
export function costChange(
  { product, unitCost }: FormLine,
  { currency, rate, paid }: { currency: Purchase["currency"]; rate: string | null; paid: number },
): string | null {
  const inDollars = currency === "USD" && Boolean(product.lastCostUsd);
  const last = inDollars ? product.lastCostUsd : product.lastCostPen;
  const lastRate = product.lastCostIgvRate ?? "0";
  const factor = currency === "PEN" || inDollars ? 1 : Number(rate);
  if (!last || !Number(last) || !isNumber(unitCost) || !Number(unitCost) || !factor) return null;
  // In tenths of a percent: 2.40 over 2.00 is 20%, not 19.99…%.
  const change = Math.round(((Number(unitCost) * paid * factor) / Number(withIgv(last, lastRate)) - 1) * 1000) / 1000;
  if (Math.abs(change) < BIG_CHANGE) return null;
  const percent = `${Math.round(Math.abs(change) * 100).toLocaleString("en-US")}%`;
  return `${change > 0 ? "Subió" : "Bajó"} ${percent}: el último costo fue ${formatWithIgv(last, lastRate, inDollars ? "USD" : "PEN")}.`;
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
  const totals = totalsOf(values, igvRate);
  // Without IGV, but what cannot be read goes as it is, to be marked as wrong.
  const net = (line: FormLine) => {
    const taxed = igvTypeOf(line, values.documentType) === "taxed";
    return isNumber(line.unitCost) ? withoutIgv(line.unitCost, (taxed && igvRate) || "0") : orNull(line.unitCost);
  };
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
    discount: isNumber(values.discount) ? totals.netDiscount : (orNull(values.discount) ?? "0"),
    // The API calculates its own: ours only when it is another.
    igv: orNull(values.igv) ?? (totals.igv === totals.apiIgv ? null : totals.igv),
    lines: lines.map((line) => ({
      productId: line.product.id,
      quantity: line.quantity,
      unitCost: net(line),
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
  // Its costs cannot be told from their IGV.
  if (totals.igv === null) errors.issueDate ??= "Falta la tasa de IGV de esta fecha.";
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
    const { total, apiIgv, calculatedIgv } = totals;
    if (!errors.discount && total.startsWith("-")) errors.discount = "Es mayor que el importe de los productos.";
    if (!errors.igv && values.igv && calculatedIgv) {
      const difference = decimal(values.igv).minus(decimal(apiIgv)).abs();
      if (difference.gt(decimal(IGV_TOLERANCE))) {
        errors.igv = `No coincide con el calculado, ${calculatedIgv}. Revisa cantidades y costos.`;
      }
    }
  }
  return { request: (Object.keys(errors).length === 0 && parsed.data) || null, errors };
}
