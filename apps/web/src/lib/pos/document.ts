import { BOLETA_ANONYMOUS_MAX, type Cents, isValidRuc, type RequestedDocument } from "@ticketya/shared";
import type { CartCustomer, CartItem, CartState } from "./cart";
import { validateCustomer } from "./customer";

/** What the customer takes: the sale note alone, or also a boleta or factura that the ERP issues later. */
export type DocumentChoice = RequestedDocument | "none";

export const DOCUMENT_CHOICES: ReadonlyArray<{ value: DocumentChoice; label: string }> = [
  { value: "none", label: "Solo nota de venta" },
  { value: "boleta", label: "Boleta" },
  { value: "factura", label: "Factura" },
];

export function documentLabel(document: DocumentChoice): string {
  return DOCUMENT_CHOICES.find((choice) => choice.value === document)?.label ?? document;
}

export interface DocumentRequest {
  document: DocumentChoice;
  /** As typed in the payment dialog, apart from the cart's customer until the sale is issued. */
  customer: CartCustomer;
}

const EMPTY: CartCustomer = { docType: "dni", docNumber: "", name: "" };
/** SUNAT's minimum for a customer's name. */
const MIN_NAME = 3;

function customerFor(document: DocumentChoice, customer: CartCustomer | null): CartCustomer {
  if (document === "factura") return customer?.docType === "ruc" ? customer : { ...EMPTY, docType: "ruc" };
  return customer ? { ...customer, docType: customer.docType ?? "dni" } : EMPTY;
}

/**
 * The request of a sale in progress: what the seller chose, or the register's default. `documents`
 * comes from the last sync; null means that the business has no ERP, so there is nothing to choose.
 */
export function currentRequest(
  cart: Pick<CartState, "request" | "customer">,
  documents: { default: RequestedDocument | null } | null,
): DocumentRequest | null {
  if (!documents) return null;
  if (cart.request) return cart.request;
  const document = documents.default ?? "none";
  return { document, customer: customerFor(document, cart.customer) };
}

/** Changes the document, keeping the customer when it also serves for the new one. */
export function chooseDocument(
  request: DocumentRequest,
  document: DocumentChoice,
  cartCustomer: CartCustomer | null,
): DocumentRequest {
  const typed = request.customer.docNumber.trim() !== "" || request.customer.name.trim() !== "";
  return { document, customer: customerFor(document, typed ? request.customer : cartCustomer) };
}

export interface DocumentCheck {
  number: string | null;
  name: string | null;
}

export function needsCustomer(document: DocumentChoice, total: Cents): boolean {
  return document === "factura" || (document === "boleta" && total > BOLETA_ANONYMOUS_MAX);
}

/** Spanish errors that stop the sale before charging, or null when the document can be asked for. */
export function checkDocument({ document, customer }: DocumentRequest, total: Cents): DocumentCheck | null {
  if (document === "none") return null;
  const docNumber = customer.docNumber.trim();
  const name = customer.name.trim();
  const required = needsCustomer(document, total);
  const check: DocumentCheck = { number: null, name: null };
  if (docNumber === "") {
    if (document === "factura") check.number = "Ingresa el RUC del cliente.";
    else if (required) check.number = "Una boleta de más de S/ 700 necesita el documento del cliente.";
  } else {
    check.number = validateCustomer({ ...customer, name: "" });
    if (!check.number && customer.docType === "ruc" && !isValidRuc(docNumber)) {
      check.number = "Este RUC no es válido. Revisa los números.";
    }
  }
  if ((required || docNumber !== "") && name.length < MIN_NAME) {
    check.name = document === "factura" ? "Ingresa la razón social del cliente." : "Ingresa el nombre del cliente.";
  }
  return check.number || check.name ? check : null;
}

/** The ERP cannot put a line without price in a boleta or factura on its own: someone has to look at it. */
export function hasFreeLine(items: ReadonlyArray<Pick<CartItem, "quantity" | "unitPrice" | "discount">>): boolean {
  return items.some((item) => Math.round(item.quantity * item.unitPrice) - item.discount === 0);
}
