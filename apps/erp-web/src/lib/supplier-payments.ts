import type { RecordSupplierPaymentRequest, SupplierPaymentSummary } from "@ticketya/erp-api/schemas/supplier-payments";
import type { Currency } from "./amounts";
import { type COLLECTING, checkAmounts } from "./collections";
import { isIsoDate } from "./dates";
import type { Payable } from "./payables";

export const SUPPLIER_PAYMENTS_PATH = "/purchases/payments";

export type SupplierPaymentMethod = SupplierPaymentSummary["method"];

/** What is owed for a purchase, to pay it. */
export interface Debt {
  /** Of the purchase. */
  id: string;
  purchase: Payable["purchase"];
  dueDate: string;
  payment: { balance: string };
}

/** A payment is of one branch and one currency: the purchases of each, in the order they come but for `first`. */
export function debtAccounts(payables: readonly Payable[], first?: string) {
  const accounts = new Map<string, { branchId: string; currency: Currency; debts: Debt[] }>();
  for (const { branchId, currency, purchase, dueDate, balance } of [...payables].sort(
    (a, b) => Number(b.purchase.id === first) - Number(a.purchase.id === first),
  )) {
    // Below zero, the supplier is the one who owes.
    if (Number(balance) <= 0) continue;
    const key = `${branchId} ${currency}`;
    const account = accounts.get(key) ?? { branchId, currency, debts: [] };
    account.debts.push({ id: purchase.id, purchase, dueDate, payment: { balance } });
    accounts.set(key, account);
  }
  return [...accounts].map(([key, account]) => ({ key, ...account }));
}

const PAYING: typeof COLLECTING = {
  howMuch: "Escribe cuánto pagaste.",
  owes: "Debes",
  tooMuch: "Es más de lo que debes",
  spread: "En las compras repartiste",
  tooMany: (count) => `Paga ${count} compras y cada pago puede tener 100. Regístralo en partes.`,
};

export interface SupplierPaymentTyped {
  method: SupplierPaymentMethod | "";
  reference: string;
  paidDate: string;
  paid: string;
  /** By purchase, as typed. */
  amounts: Readonly<Record<string, string>>;
}

/** Checks a payment as the API will. What is wrong, by field or purchase; or what to send. */
export function checkSupplierPayment(
  { method, reference, paidDate, paid: total, amounts }: SupplierPaymentTyped,
  {
    supplierId,
    currency,
    debts,
    today,
  }: { supplierId: string; currency: Currency; debts: readonly Debt[]; today: string },
): { errors: Record<string, string>; request: RecordSupplierPaymentRequest | null } {
  const { errors, wrong, paid } = checkAmounts(total, amounts, { currency, debts, words: PAYING });
  if (wrong) errors.paid = wrong;
  if (!method) errors.method = "Elige cómo pagaste.";
  if (!isIsoDate(paidDate)) errors.paidDate = "Escribe la fecha.";
  else if (paidDate > today) errors.paidDate = "No puede ser futura.";
  // As in the API.
  else if (paidDate < "2000-01-01") errors.paidDate = "Revisa el año.";
  if (!method || Object.keys(errors).length > 0) return { errors, request: null };
  return {
    errors,
    request: {
      ...{ supplierId, method, paidDate },
      // Hidden for cash, though it was typed for another method.
      reference: (method !== "cash" && reference.trim()) || null,
      purchases: paid.map(({ id, amount }) => ({ purchaseId: id, amount })),
    },
  };
}
