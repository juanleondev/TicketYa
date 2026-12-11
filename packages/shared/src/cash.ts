import type { Cents } from "./money";
import type { CashMovementDirection, CashMovementReason } from "./schemas/cash-movement";

/** Labels shown in the POS, the admin panel and the Excel export. */
export const CASH_MOVEMENT_DIRECTION_LABELS: Record<CashMovementDirection, string> = {
  in: "Ingreso",
  out: "Salida",
};

export const CASH_MOVEMENT_REASON_LABELS: Record<CashMovementReason, string> = {
  loan: "Préstamo",
  expense: "Gasto",
  withdrawal: "Retiro del dueño",
  other_out: "Otra salida",
  float: "Sencillo / fondo",
  loan_repayment: "Devolución de préstamo",
  other_in: "Otro ingreso",
};

/**
 * What a loan still owes after its repayments (partial repayments allowed).
 * Never negative: an over-repayment that slipped in counts as fully paid.
 */
export function outstandingAmount(loanAmount: Cents, repayments: ReadonlyArray<Cents | { amount: Cents }>): Cents {
  const repaid = repayments.reduce<number>(
    (sum, repayment) => sum + (typeof repayment === "number" ? repayment : repayment.amount),
    0,
  );
  return Math.max(0, loanAmount - repaid);
}
