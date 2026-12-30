import type { Transfer, TransferDetail } from "@ticketya/erp-api/schemas/stock-transfers";
import type { Role } from "@ticketya/erp-api/session";
import { parseAmount } from "./amounts";
import { subtract } from "./stock";

export const TRANSFER_STATUSES: Record<Transfer["status"], string> = {
  sent: "En camino",
  received: "Recibido",
  cancelled: "Anulado",
};

export const describeStatus = ({ status, hasDifferences }: Pick<Transfer, "status" | "hasDifferences">) =>
  hasDifferences ? "Recibido con diferencias" : TRANSFER_STATUSES[status];

export const describeEnd = ({ branch, warehouse }: Transfer["from"]) => `${branch.name}, ${warehouse.name}`;

/** As in the API: the others only look at the stock. */
export const canMoveStock = (roles: readonly Role[]) => roles.some((role) => role === "owner" || role === "warehouse");

const WRONG_QUANTITY = "Escribe una cantidad, con 4 decimales como máximo.";

/** What is wrong with a quantity as typed, or null. */
export function checkQuantity(text: string, { zero = false } = {}): string | null {
  const value = parseAmount(text, "quantity");
  // Ten whole digits are the most the API takes.
  if (value === null || /^\d{11}/.test(value)) return WRONG_QUANTITY;
  return zero || Number(value) > 0 ? null : "Debe ser más de cero.";
}

/** What arrived less what was sent: `"-2"`. Null while one of them cannot be read. */
export function differenceOf(sent: string, received: string | null): string | null {
  const value = received === null ? null : parseAmount(received, "quantity");
  return value === null ? null : subtract(value, sent);
}

export type TransferLine = TransferDetail["lines"][number];
