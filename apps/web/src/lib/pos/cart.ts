import {
  type Cents,
  computeSaleNoteTotals,
  type Product,
  type RequestedDocument,
  type SaleNoteInput,
  type SaleNoteTotals,
} from "@ticketya/shared";
import { chooseDocument, type DocumentRequest } from "./document";

export type CustomerDocType = NonNullable<NonNullable<SaleNoteInput["customer"]>["docType"]>;

/** Cart line; amounts in céntimos. `productId` is null for free-text items. */
export interface CartItem {
  id: string;
  productId: string | null;
  description: string;
  quantity: number;
  unitPrice: Cents;
  discount: Cents;
  sku: string | null;
  unit: string | null;
  /** Original price in US cents when the store has it in dollars. Informative: the sale is in soles. */
  priceUsd?: Cents | null;
}

export interface CartCustomer {
  docType: CustomerDocType | null;
  docNumber: string;
  name: string;
}

export interface CartState {
  items: CartItem[];
  /** Note-level discount, applied after item discounts. */
  discount: Cents;
  customer: CartCustomer | null;
  /** Document chosen in the payment dialog; null until then, so the register's default applies. */
  request: DocumentRequest | null;
}

export type CartAction =
  | {
      type: "addProduct";
      id: string;
      product: Pick<Product, "id" | "name" | "price" | "sku" | "unit"> & Partial<Pick<Product, "priceUsd">>;
      /** The price was just read from the store's system: it replaces the one of an existing line. */
      livePrice?: boolean;
    }
  | { type: "addFree"; id: string; description: string; unitPrice: Cents }
  | { type: "setQuantity"; id: string; quantity: number }
  | { type: "setUnitPrice"; id: string; unitPrice: Cents }
  | { type: "setItemDiscount"; id: string; discount: Cents }
  | { type: "remove"; id: string }
  | { type: "setNoteDiscount"; discount: Cents }
  | { type: "setCustomer"; customer: CartCustomer | null }
  | { type: "setRequest"; request: DocumentRequest }
  | { type: "clear" };

export const emptyCart: CartState = { items: [], discount: 0, customer: null, request: null };

const NO_CUSTOMER: CartCustomer = { docType: null, docNumber: "", name: "" };

const sameCustomer = (a: CartCustomer | null, b: CartCustomer | null) =>
  a?.docType === b?.docType && a?.docNumber === b?.docNumber && a?.name === b?.name;

/** Gross amount of a line before its discount. */
export function lineGross(item: Pick<CartItem, "quantity" | "unitPrice">): Cents {
  return Math.round(item.quantity * item.unitPrice);
}

const roundQuantity = (quantity: number) => Math.round(quantity * 1000) / 1000;

// Discounts never exceed what they discount, so totals stay non-negative.
function clampItem(item: CartItem): CartItem {
  const discount = Math.min(item.discount, lineGross(item));
  return discount === item.discount ? item : { ...item, discount };
}

function clampNoteDiscount(state: CartState): CartState {
  const { subtotal, itemsDiscount } = computeSaleNoteTotals(state.items);
  const max = subtotal - itemsDiscount;
  return state.discount > max ? { ...state, discount: Math.max(0, max) } : state;
}

function updateItem(state: CartState, id: string, update: (item: CartItem) => CartItem): CartState {
  return clampNoteDiscount({
    ...state,
    items: state.items.map((item) => (item.id === id ? clampItem(update(item)) : item)),
  });
}

/** Pure cart reducer. IDs come in the actions so the reducer stays deterministic. */
export function cartReducer(state: CartState, action: CartAction): CartState {
  switch (action.type) {
    case "addProduct": {
      // Scanning the same product again adds one more unit to its line.
      const existing = state.items.find((item) => item.productId === action.product.id);
      const { product } = action;
      if (existing) {
        return updateItem(state, existing.id, (item) => ({
          ...item,
          quantity: item.quantity + 1,
          unitPrice: action.livePrice ? product.price : item.unitPrice,
          priceUsd: action.livePrice ? product.priceUsd : item.priceUsd,
        }));
      }
      const item: CartItem = {
        id: action.id,
        productId: product.id,
        description: product.name,
        quantity: 1,
        unitPrice: product.price,
        discount: 0,
        sku: product.sku,
        unit: product.unit,
        priceUsd: product.priceUsd,
      };
      return { ...state, items: [...state.items, item] };
    }
    case "addFree": {
      const description = action.description.trim();
      if (description === "") return state;
      const item: CartItem = {
        id: action.id,
        productId: null,
        description,
        quantity: 1,
        unitPrice: action.unitPrice,
        discount: 0,
        sku: null,
        unit: null,
      };
      return { ...state, items: [...state.items, item] };
    }
    case "setQuantity": {
      const quantity = roundQuantity(action.quantity);
      if (!(quantity > 0)) return state;
      return updateItem(state, action.id, (item) => ({ ...item, quantity }));
    }
    case "setUnitPrice":
      // Catalog prices come from the store system; only free items are editable.
      return updateItem(state, action.id, (item) =>
        item.productId === null ? { ...item, unitPrice: Math.max(0, Math.round(action.unitPrice)) } : item,
      );
    case "setItemDiscount":
      return updateItem(state, action.id, (item) => ({ ...item, discount: Math.max(0, Math.round(action.discount)) }));
    case "remove": {
      const items = state.items.filter((item) => item.id !== action.id);
      // An empty cart is another sale: it must not ask for a document in the name of the previous customer.
      return clampNoteDiscount({ ...state, items, request: items.length === 0 ? null : state.request });
    }
    case "setNoteDiscount":
      return clampNoteDiscount({ ...state, discount: Math.max(0, Math.round(action.discount)) });
    case "setCustomer":
      if (sameCustomer(state.customer, action.customer)) return state;
      return {
        ...state,
        customer: action.customer,
        request:
          state.request &&
          chooseDocument(
            { ...state.request, customer: NO_CUSTOMER, aside: null },
            state.request.document,
            action.customer,
          ),
      };
    case "setRequest":
      return { ...state, request: action.request };
    case "clear":
      return emptyCart;
  }
}

export function cartTotals(state: CartState): SaleNoteTotals {
  return computeSaleNoteTotals(state.items, state.discount);
}

/** Customer as sent to the API, or null when the seller left it empty. */
export function toSaleNoteCustomer(customer: CartCustomer | null): SaleNoteInput["customer"] {
  if (!customer) return null;
  const docNumber = customer.docNumber.trim();
  const name = customer.name.trim();
  if (docNumber === "" && name === "") return null;
  return { docType: docNumber === "" ? null : customer.docType, docNumber: docNumber || null, name: name || null };
}

export interface SaleNoteDraftContext {
  storeId: string;
  registerId: string;
  series: string;
  sellerId: string;
  payments: SaleNoteInput["payments"];
  tendered: Cents | null;
  issuedAt: string;
  newId: () => string;
  /** With a document, its customer is the sale's. */
  request?: { document: RequestedDocument; customer: CartCustomer } | null;
}

/** Sale note without its number, which is assigned when it is stored. */
export type SaleNoteDraft = Omit<SaleNoteInput, "number">;

export function buildSaleNoteDraft(state: CartState, context: SaleNoteDraftContext): SaleNoteDraft {
  // The ERP takes the letters of a passport or CE in capitals.
  const documentCustomer = context.request && {
    ...context.request.customer,
    docNumber: context.request.customer.docNumber.toUpperCase(),
  };
  return {
    id: context.newId(),
    storeId: context.storeId,
    registerId: context.registerId,
    series: context.series,
    sellerId: context.sellerId,
    customer: toSaleNoteCustomer(documentCustomer ?? state.customer),
    requestedDocument: context.request?.document ?? null,
    items: state.items.map((item) => ({
      id: item.id,
      productId: item.productId,
      description: item.description,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      discount: item.discount,
    })),
    payments: context.payments,
    discount: state.discount,
    tendered: context.tendered,
    note: null,
    issuedAt: context.issuedAt,
  };
}
