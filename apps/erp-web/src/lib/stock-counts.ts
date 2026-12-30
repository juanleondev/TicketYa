import type { Count, SaveCountLinesRequest } from "@ticketya/erp-api/schemas/stock-counts";
import { parseAmount } from "./amounts";
import { subtract } from "./stock";
import { checkQuantity } from "./transfers";

export const COUNTS_PATH = "/inventory/counts";

export const COUNT_STATUSES: Record<Count["status"], string> = {
  open: "Abierto",
  applied: "Aplicado",
  cancelled: "Anulado",
};

export const LINE_STATES = { pending: "Sin contar", counted: "Contados", different: "Con diferencia" } as const;

/** What it counts: a family, or all of the warehouse. */
export const describeScope = ({ family }: Pick<Count, "family">) => family?.name ?? "Todos los productos";

/** What was counted of a product and is not saved yet. */
export interface CountEntry {
  product: { id: string; code: string; name: string; unit: string };
  /** As typed. */
  quantity: string;
  /** When it was typed, in the time of the server. Null when that is not known. */
  countedAt: string | null;
  /** What the count already had of it was added to `quantity`. */
  sum?: boolean;
}

/** What the API takes at once. */
export const MAX_ENTRIES = 500;

/** A product to count, its first reading, or one more unit of it. */
export function addEntry(
  entries: readonly CountEntry[],
  product: CountEntry["product"],
  scanned: boolean,
  countedAt: string | null,
): CountEntry[] {
  const found = entries.find((entry) => entry.product.id === product.id);
  if (!found) {
    if (entries.length >= MAX_ENTRIES) return [...entries];
    // First: that is where they look.
    return [{ product, quantity: scanned ? "1" : "", countedAt }, ...entries];
  }
  const typed = found.quantity.trim() === "" ? "0" : parseAmount(found.quantity, "quantity");
  if (!scanned || typed === null) return [...entries];
  const next = { ...found, quantity: subtract(typed, "-1"), countedAt };
  return entries.map((entry) => (entry === found ? next : entry));
}

/** What is sent, or null while a quantity cannot be read. Zero is an answer too: there is none. */
export function countRequest(entries: readonly CountEntry[]): SaveCountLinesRequest | null {
  if (entries.length === 0 || entries.some(({ quantity }) => checkQuantity(quantity, { zero: true }))) return null;
  return {
    lines: entries.map(({ product, quantity, countedAt }) => ({
      productId: product.id,
      quantity: parseAmount(quantity, "quantity"),
      // Without it, the API takes the moment it is saved.
      ...(countedAt && { countedAt }),
    })),
  };
}

/** How far this computer is from the server, by the `Date` of an answer, which has no milliseconds. */
export function clockOffset(date: string | null, now: number): number | null {
  const server = date ? Date.parse(date) : Number.NaN;
  // The API takes back what is a moment ahead, but a sale just before would look like one made after counting.
  return Number.isNaN(server) ? null : server + 1000 - now;
}
