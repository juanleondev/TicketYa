import type { AdjustmentDetail, CreateAdjustmentRequest } from "@ticketya/erp-api/schemas/stock-adjustments";
import type { Session } from "@ticketya/erp-api/session";
import { decimal, toQuantity } from "@ticketya/erp-db/decimal";
import { formatAmount, parseAmount } from "./amounts";

export const ADJUSTMENTS_PATH = "/inventory/adjustments";

/** As in the API: the owner and the warehouse. */
export const canMoveStock = ({ roles }: Session) => roles.some((role) => role === "owner" || role === "warehouse");

export const DIRECTIONS = { out: "Sale", in: "Entra" } as const;
export type Direction = keyof typeof DIRECTIONS;

/** A product of an adjustment that is being written. */
export interface AdjustmentLine {
  product: { id: string; code: string; name: string; unit: string };
  direction: Direction;
  /** As it was typed when it cannot be read. */
  quantity: string;
}

/** What the API takes at once. */
export const MAX_LINES = 500;

/** With its sign, as the API takes it. Null when what was typed is not a quantity above zero. */
export function signedQuantity({ direction, quantity }: Pick<AdjustmentLine, "direction" | "quantity">): string | null {
  const read = parseAmount(quantity, "quantity");
  if (read === null || Number(read) === 0 || (read.split(".")[0] ?? "").length > 10) return null;
  return direction === "out" ? `-${read}` : read;
}

/** What there would be after the line, or null while it cannot be known. */
export function stockAfter(line: AdjustmentLine, stock: string | undefined): string | null {
  const change = signedQuantity(line);
  return change === null || stock === undefined ? null : toQuantity(decimal(stock).plus(change));
}

/** The lines that undo an adjustment. */
export const oppositeLines = ({ lines }: Pick<AdjustmentDetail, "lines">): AdjustmentLine[] =>
  lines.map(({ product, quantity }) => ({
    product,
    direction: quantity.startsWith("-") ? "in" : "out",
    quantity: formatAmount(quantity.replace("-", ""), "quantity"),
  }));

/** What is sent, or null while something is missing. */
export function adjustmentRequest(
  warehouseId: string,
  reason: string,
  lines: readonly AdjustmentLine[],
): CreateAdjustmentRequest | null {
  const ready = lines.flatMap((line) => {
    const quantity = signedQuantity(line);
    return quantity === null ? [] : [{ productId: line.product.id, quantity }];
  });
  if (!reason.trim() || lines.length === 0 || ready.length < lines.length) return null;
  return { warehouseId, reason: reason.trim(), lines: ready };
}
