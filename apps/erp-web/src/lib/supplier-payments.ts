import type { Purchase, SupplierRefundRequest } from "@ticketya/erp-api/schemas/purchases";
import type { RecordSupplierPaymentRequest, SupplierPaymentSummary } from "@ticketya/erp-api/schemas/supplier-payments";
import { decimal } from "@ticketya/erp-db/decimal";
import { type Currency, formatMoney, parseAmount } from "./amounts";
import { type COLLECTING, checkAmounts } from "./collections";
import { formatDate, isIsoDate } from "./dates";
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

export interface SupplierRefundTyped {
  amount: string;
  date: string;
  method: SupplierPaymentMethod | "";
  reference: string;
}

/** Checks the money that a supplier gave back as the API will. `owes`: what it still has to give back. */
export function checkSupplierRefund(
  { amount, date, method, reference }: SupplierRefundTyped,
  { currency, issueDate, owes }: Pick<Purchase, "currency" | "issueDate"> & { owes: string },
  today: string,
): { errors: { amount?: string; date?: string; method?: string }; request: SupplierRefundRequest | null } {
  const errors: { amount?: string; date?: string; method?: string } = {};
  const money = parseAmount(amount, "amount", currency);
  if (!money && amount) errors.amount = "Escribe un monto válido, como 120.50.";
  else if (!money || decimal(money).eq("0")) errors.amount = "Escribe cuánto te devolvió.";
  else if (decimal(money).gt(owes)) errors.amount = `Es más de lo que te debe: ${formatMoney(owes, currency)}.`;
  if (!method) errors.method = "Elige cómo te lo devolvió.";
  if (!isIsoDate(date)) errors.date = "Escribe la fecha.";
  else if (date > today) errors.date = "No puede ser futura.";
  else if (issueDate && date < issueDate) errors.date = `La compra fue el ${formatDate(issueDate)}.`;
  if (!money || !method || Object.keys(errors).length > 0) return { errors, request: null };
  // Hidden for cash, though it was typed for another method.
  return {
    errors,
    request: { amount: money, method, refundedDate: date, reference: (method !== "cash" && reference.trim()) || null },
  };
}
