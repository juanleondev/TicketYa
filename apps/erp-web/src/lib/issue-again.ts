import type { Party } from "@ticketya/erp-api/schemas/parties";
import { SUNAT_UNITS } from "@ticketya/erp-api/schemas/product-catalogs";
import type { Product } from "@ticketya/erp-api/schemas/products";
import type { SalesDocument } from "@ticketya/erp-api/schemas/sales-documents";
import type { PaymentMethodKind } from "@ticketya/shared";
import { parseAmount } from "./amounts";
import { EMPTY_PAYMENT, METHODS, type PaymentDraft } from "./payment";
import { type Draft, freeLine, productLine, type UnitCode } from "./sales-document";

type Closed = Pick<SalesDocument, "type" | "currency" | "issueDate" | "lines" | "payment">;

const isMethod = (method: string): method is PaymentMethodKind => method in METHODS;
const isUnit = (code: string): code is UnitCode => code in SUNAT_UNITS;

/** How it was going to be paid. What was collected later is not part of the sale. */
function paymentOf({ payment, issueDate }: Closed): PaymentDraft {
  if (!payment) return EMPTY_PAYMENT;
  if (payment.condition === "credit") {
    const { instalments, dueDate } = payment;
    const days = Math.round((Date.parse(dueDate) - Date.parse(issueDate)) / 86_400_000);
    return {
      ...EMPTY_PAYMENT,
      condition: "credit",
      ...(instalments.length > 1
        ? { instalments: instalments.map((row) => ({ ...row, key: crypto.randomUUID() })) }
        : { days: String(days) }),
    };
  }
  const payments = payment.payments.flatMap(({ method, amount, reference, collectionId }) =>
    collectionId === null && isMethod(method)
      ? [{ key: crypto.randomUUID(), method, amount, reference: reference ?? "" }]
      : [],
  );
  const [only] = payments;
  if (!only) return EMPTY_PAYMENT;
  // Alone it pays everything, and its amount is not seen.
  return { ...EMPTY_PAYMENT, payments: payments.length === 1 ? [{ ...only, amount: "" }] : payments };
}

/**
 * The draft of the document that replaces one that was closed, for somebody to check. `missing` says what it had and
 * cannot be sold any more, so that nothing is left out without a word.
 */
export function draftFrom(
  document: Closed & Pick<SalesDocument, "customer">,
  /** As they are now, by their id: a price or a tax may have changed, but what was agreed is in the document. */
  products: ReadonlyMap<string, Product>,
  customer: Party | null,
): { draft: Draft; missing: string[] } {
  const missing: string[] = [];
  const usable = customer?.isCustomer && !customer.deletedAt ? customer : null;
  if (document.customer && !usable) missing.push(`El cliente ${document.customer.name}`);
  const lines = document.lines.flatMap((line) => {
    const typed = {
      quantity: parseAmount(line.quantity, "quantity") ?? line.quantity,
      unitPrice: parseAmount(line.unitPrice, "price") ?? line.unitPrice,
    };
    if (!line.productId) {
      const unit = isUnit(line.unitSunatCode) ? line.unitSunatCode : "NIU";
      return [{ ...freeLine(), ...typed, description: line.description, unit }];
    }
    const product = products.get(line.productId);
    if (product?.active) return [{ ...productLine(product, document.currency), ...typed }];
    missing.push(`${typed.quantity} × ${line.description}`);
    return [];
  });
  return {
    draft: {
      type: document.type === "factura" ? "factura" : "boleta",
      customer: usable,
      currency: document.currency,
      lines,
      payment: paymentOf(document),
    },
    missing,
  };
}
