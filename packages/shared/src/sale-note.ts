import type { Cents } from "./money";
import type { SaleNoteItemInput } from "./schemas/sale-note";

export interface SaleNoteTotals {
  subtotal: Cents;
  itemsDiscount: Cents;
  noteDiscount: Cents;
  total: Cents;
}

export function lineTotal(item: Pick<SaleNoteItemInput, "quantity" | "unitPrice" | "discount">): Cents {
  return Math.round(item.quantity * item.unitPrice) - item.discount;
}

export function computeSaleNoteTotals(
  items: ReadonlyArray<Pick<SaleNoteItemInput, "quantity" | "unitPrice" | "discount">>,
  noteDiscount: Cents = 0,
): SaleNoteTotals {
  let subtotal = 0;
  let itemsDiscount = 0;
  for (const item of items) {
    subtotal += Math.round(item.quantity * item.unitPrice);
    itemsDiscount += item.discount;
  }
  return {
    subtotal,
    itemsDiscount,
    noteDiscount,
    total: subtotal - itemsDiscount - noteDiscount,
  };
}

/** Formats a sale note number as it is printed, e.g. `NV01-00000123`. */
export function formatSaleNoteNumber(series: string, number: number): string {
  return `${series}-${String(number).padStart(8, "0")}`;
}
