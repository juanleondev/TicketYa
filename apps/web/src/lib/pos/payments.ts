import { type Cents, formatPEN, type PaymentMethod, type SaleNotePaymentInput } from "@ticketya/shared";
import { parseSoles } from "./money";
import { acceptsVoucher } from "./vouchers";

/** Payment row as edited in the payment dialog (amounts still as typed). */
export interface PaymentLine {
  id: string;
  methodId: string;
  amount: string;
  reference: string;
  /** Photo of the payment proof, for methods that accept one. */
  voucherId: string | null;
}

export interface PaymentCheck {
  ok: boolean;
  /** Errors about the whole payment, in Spanish. */
  errors: string[];
  /** Errors per line id, in Spanish. */
  lineErrors: Record<string, string>;
  paid: Cents;
  /** `total - paid`: positive when something is missing, negative when paid in excess. */
  remaining: Cents;
  /** Part of the total paid with cash methods. */
  cashAmount: Cents;
  /** Cash handed over by the customer, when typed and there is a cash line. */
  tendered: Cents | null;
  change: Cents | null;
  payments: Omit<SaleNotePaymentInput, "id">[];
}

export const MAX_PAYMENT_LINES = 10;
const MAX_REFERENCE_LENGTH = 64;

/**
 * Validates the payment dialog: amounts must add up exactly to the total,
 * methods that require it need an operation number, and the cash tendered
 * (optional) must cover the cash part; the difference is the change.
 */
export function checkPayments(
  total: Cents,
  lines: readonly PaymentLine[],
  methods: readonly PaymentMethod[],
  tenderedInput = "",
): PaymentCheck {
  const errors: string[] = [];
  const lineErrors: Record<string, string> = {};
  const methodById = new Map(methods.map((method) => [method.id, method]));
  const payments: PaymentCheck["payments"] = [];
  let paid = 0;
  let cashAmount = 0;

  for (const line of lines) {
    const method = methodById.get(line.methodId);
    const amount = parseSoles(line.amount);
    const reference = line.reference.trim();
    if (!method) {
      lineErrors[line.id] = "Elige un método de pago.";
    } else if (amount === null || amount <= 0) {
      lineErrors[line.id] = "Ingresa un monto válido.";
    } else if (method.requiresReference && reference === "") {
      lineErrors[line.id] = `Ingresa el número de operación de ${method.name}.`;
    } else if (reference.length > MAX_REFERENCE_LENGTH) {
      lineErrors[line.id] = "El número de operación es demasiado largo.";
    }
    if (amount !== null && amount > 0) {
      paid += amount;
      if (method?.kind === "cash") cashAmount += amount;
    }
    if (method && amount !== null && amount > 0) {
      // A photo taken before switching the line to cash is not sent.
      const voucherId = acceptsVoucher(method) ? line.voucherId : null;
      payments.push({ paymentMethodId: method.id, amount, reference: reference || null, voucherId });
    }
  }

  if (lines.length > MAX_PAYMENT_LINES) errors.push(`Usa como máximo ${MAX_PAYMENT_LINES} pagos.`);
  if (total > 0 && lines.length === 0) errors.push("Agrega al menos un método de pago.");

  const remaining = total - paid;
  if (lines.length > 0 && remaining > 0) errors.push(`Falta cobrar ${formatPEN(remaining)}.`);
  if (remaining < 0) errors.push(`Los pagos exceden el total en ${formatPEN(-remaining)}.`);

  let tendered: Cents | null = null;
  let change: Cents | null = null;
  if (cashAmount > 0 && tenderedInput.trim() !== "") {
    tendered = parseSoles(tenderedInput);
    if (tendered === null) {
      errors.push("El efectivo recibido no es válido.");
    } else if (tendered < cashAmount) {
      errors.push(`El efectivo recibido es menor a ${formatPEN(cashAmount)}.`);
    } else {
      change = tendered - cashAmount;
    }
  }

  const ok = errors.length === 0 && Object.keys(lineErrors).length === 0;
  return { ok, errors, lineErrors, paid, remaining, cashAmount, tendered, change, payments };
}

const BILLS: readonly Cents[] = [1_000, 2_000, 5_000, 10_000, 20_000];

/** Quick "cash received" buttons: the exact amount plus the next round amounts and bills. */
export function quickTenderOptions(cashAmount: Cents, max = 4): Cents[] {
  if (cashAmount <= 0) return [];
  const options = new Set<Cents>([cashAmount]);
  for (const step of [1_000, 5_000, 10_000]) options.add(Math.ceil(cashAmount / step) * step);
  for (const bill of BILLS) if (bill > cashAmount) options.add(bill);
  return [...options].sort((a, b) => a - b).slice(0, max);
}
