import { isTooSmall, lineTotal, priceLines, totalsOf } from "@ticketya/erp-api/document-amounts";
import type { Party } from "@ticketya/erp-api/schemas/parties";
import { isServiceUnit, type SUNAT_UNITS } from "@ticketya/erp-api/schemas/product-catalogs";
import { COST_ROLES, type Product } from "@ticketya/erp-api/schemas/products";
import {
  ANONYMOUS_LIMIT,
  type IssueSalesDocumentRequest,
  type SalesDocument,
} from "@ticketya/erp-api/schemas/sales-documents";
import type { Role } from "@ticketya/erp-api/session";
import { decimal, sum, toQuantity } from "@ticketya/erp-db/decimal";
import { isValidRuc } from "@ticketya/shared";
import { type Currency, parseAmount } from "./amounts";
import {
  type CheckedPayment,
  checkPayment,
  EMPTY_PAYMENT,
  isUntouched,
  type PaymentDraft,
  withoutAmounts,
} from "./payment";

export type DocumentType = IssueSalesDocumentRequest["type"];
export type UnitCode = keyof typeof SUNAT_UNITS;

export const DOCUMENT_TYPES: Record<DocumentType, string> = { factura: "Factura", boleta: "Boleta" };
/** Also what credits them. */
export const ALL_DOCUMENT_TYPES: Record<SalesDocument["type"], string> = {
  ...DOCUMENT_TYPES,
  factura_credit_note: "Nota de crédito de factura",
  boleta_credit_note: "Nota de crédito de boleta",
};

export interface DraftLine {
  key: string;
  /** Null: free text. */
  product: Product | null;
  description: string;
  unit: UnitCode;
  /** As typed. */
  quantity: string;
  unitPrice: string;
}

/** A document being written: text as it was typed, valid or not. */
export interface Draft {
  type: DocumentType;
  customer: Party | null;
  currency: Currency;
  lines: DraftLine[];
  payment: PaymentDraft;
}

export const EMPTY_DRAFT: Draft = {
  type: "factura",
  customer: null,
  currency: "PEN",
  lines: [],
  payment: EMPTY_PAYMENT,
};
export const MAX_LINES = 500;

export const isEmpty = ({ customer, lines, payment }: Draft) => !customer && lines.length === 0 && isUntouched(payment);

/** As in the API. */
export const canIssue = (roles: readonly Role[]) => roles.some((role) => role === "owner" || role === "sales");

export const productLine = (product: Product, currency: Currency): DraftLine => ({
  key: crypto.randomUUID(),
  product,
  description: product.name,
  unit: "NIU",
  quantity: "1",
  // The list is in soles. Nobody decided how to turn it into dollars, so that price is typed.
  unitPrice: currency === "PEN" ? (product.listPrice ?? "") : "",
});

export const freeLine = (): DraftLine => ({
  key: crypto.randomUUID(),
  product: null,
  description: "",
  unit: "NIU",
  quantity: "1",
  unitPrice: "",
});

/** No price survives the change: 100 soles must never become 100 dollars. */
export const changeCurrency = (draft: Draft, currency: Currency): Draft =>
  currency === draft.currency
    ? draft
    : {
        ...draft,
        currency,
        lines: draft.lines.map((line) => ({
          ...line,
          unitPrice: line.product ? productLine(line.product, currency).unitPrice : "",
        })),
        payment: withoutAmounts(draft.payment),
      };

/** Above zero, and with no more digits before the point than the API takes. */
const within = (value: string | null, digits: number) =>
  value && Number(value) > 0 && (value.split(".")[0] ?? "").length <= digits ? value : null;
export const parseQuantity = (text: string) => within(parseAmount(text, "quantity"), 7);
export const parsePrice = (text: string, currency: Currency) => within(parseAmount(text, "price", currency), 9);

/** Of a product that is scanned again. */
export const oneMore = (quantity: string) => toQuantity(decimal(quantity).plus("1"));

type LineField = "description" | "quantity" | "unitPrice";
export type LineErrors = Partial<Record<LineField, string>>;

export interface CheckedDraft {
  /** What is wrong with each line, by its key. */
  lineErrors: Record<string, LineErrors>;
  customerError?: string;
  /** By the key of the line, for those that are complete. */
  lineTotals: Record<string, string>;
  /** Of the lines that are complete. Null without any. */
  totals: ReturnType<typeof totalsOf> | null;
  payment: CheckedPayment;
  /** Null while something is wrong. The same amounts as in `totals` come out of it. */
  request: Omit<IssueSalesDocumentRequest, "branchId"> | null;
}

/** Checks a draft as the API will, and works out its totals with the same code. */
export function checkDraft(
  { type, customer, currency, lines, payment }: Draft,
  { igvPercentage, today }: { igvPercentage: string; today: string },
): CheckedDraft {
  const lineErrors: Record<string, LineErrors> = {};
  const complete: { line: DraftLine; quantity: string; unitPrice: string }[] = [];
  for (const line of lines) {
    const quantity = parseQuantity(line.quantity);
    const unitPrice = parsePrice(line.unitPrice, currency);
    const errors: LineErrors = {
      ...(line.product || line.description.trim() ? {} : { description: "Escribe qué vendes." }),
      ...(quantity ? {} : { quantity: "Cantidad no válida." }),
      ...(unitPrice ? {} : { unitPrice: line.unitPrice.trim() ? "Precio no válido." : "Escribe el precio." }),
    };
    if (Object.keys(errors).length > 0) lineErrors[line.key] = errors;
    if (quantity && unitPrice) complete.push({ line, quantity, unitPrice });
  }
  const amounts = priceLines(
    complete.map(({ line, quantity, unitPrice }) => ({
      igvType: line.product?.igvType ?? "taxed",
      quantity,
      unitPrice,
    })),
    igvPercentage,
  );
  amounts.forEach((amount, index) => {
    const key = complete[index]?.line.key;
    if (key && isTooSmall(amount)) lineErrors[key] = { ...lineErrors[key], unitPrice: "El importe es muy pequeño." };
  });
  const totals = amounts.length > 0 ? totalsOf(amounts) : null;

  let customerError: string | undefined;
  if (type === "factura") {
    if (!customer) customerError = "Elige el cliente de la factura.";
    else if (customer.docType !== "ruc" || !isValidRuc(customer.docNumber))
      customerError = "Una factura necesita un cliente con RUC. Si no tiene, emite una boleta.";
  } else if (!customer) {
    if (currency === "USD") customerError = "Una boleta en dólares necesita los datos del cliente.";
    else if (totals && decimal(totals.total).gt(ANONYMOUS_LIMIT))
      customerError = `Una boleta de más de S/ ${ANONYMOUS_LIMIT} necesita los datos del cliente.`;
  }

  const paid = checkPayment(payment, { total: totals?.total ?? null, currency, customer, today });
  const ready = lines.length > 0 && !customerError && Object.keys(lineErrors).length === 0;
  return {
    lineErrors,
    customerError,
    lineTotals: Object.fromEntries(complete.map((item) => [item.line.key, lineTotal(item)])),
    totals,
    payment: paid,
    request:
      ready && paid.request
        ? {
            type,
            customerId: customer?.id ?? null,
            currency,
            payment: paid.request,
            lines: complete.map(({ line, quantity, unitPrice }) =>
              line.product
                ? { productId: line.product.id, quantity, unitPrice }
                : { description: line.description.trim(), unit: line.unit, quantity, unitPrice },
            ),
          }
        : null,
  };
}

/** Services have no stock, nor has free text. */
export const hasStock = (product: Product | null): product is Product =>
  product !== null && !isServiceUnit(product.unit.sunatCode);

/** What each product would have left, by its id, adding up its lines. */
export function stockLeft(
  lines: readonly DraftLine[],
  stock: Readonly<Record<string, string>>,
): Record<string, string> {
  const left: Record<string, string> = {};
  for (const [id, quantity] of Object.entries(stock)) {
    const sold = lines.flatMap(({ product, quantity }) => (product?.id === id && parseQuantity(quantity)) || []);
    left[id] = toQuantity(decimal(quantity).minus(sum(sold)));
  }
  return left;
}

/**
 * Warnings about a price, only for who may see the cost. `rate`: soles per dollar, for a document in dollars; null when
 * it is not known, and then there is nothing to compare.
 */
export function priceWarnings(
  { product, unitPrice }: DraftLine,
  {
    roles,
    igvPercentage,
    currency,
    rate,
  }: { roles: readonly Role[]; igvPercentage: string; currency: Currency; rate: string | null },
): string[] {
  const typed = parsePrice(unitPrice, currency);
  if (!product || !typed || rate === null || !roles.some((role) => COST_ROLES.includes(role))) return [];
  const soles = decimal(typed).times(rate);
  const warnings: string[] = [];
  // The cost has no IGV, and neither has the price of an exempt product.
  const cost =
    product.lastCostPen && product.igvType === "taxed"
      ? decimal(product.lastCostPen).times(decimal(igvPercentage).div("100").plus("1"))
      : product.lastCostPen;
  if (cost && soles.lt(cost)) warnings.push("Por debajo del costo");
  if (product.minPrice && soles.lt(product.minPrice)) warnings.push("Por debajo del precio mínimo");
  return warnings;
}
