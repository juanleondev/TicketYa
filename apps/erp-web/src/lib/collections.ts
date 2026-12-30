import type { CollectionSummary, RecordCollectionRequest } from "@ticketya/erp-api/schemas/collections";
import type { AgingResponse, StatementResponse } from "@ticketya/erp-api/schemas/receivables";
import type { PendingRefund, RecordRefundRequest } from "@ticketya/erp-api/schemas/refunds";
import type { SalesDocumentSummary } from "@ticketya/erp-api/schemas/sales-documents";
import type { Role } from "@ticketya/erp-api/session";
import { decimal, sum, toAmount } from "@ticketya/erp-db/decimal";
import type { XlsxSheet } from "@ticketya/shared/xlsx";
import { type Currency, formatMoney, parseAmount } from "./amounts";
import { excelDate, formatDate, isIsoDate } from "./dates";
import { METHODS } from "./payment";

export type Debtor = AgingResponse["debtors"][number];
export type Aging = AgingResponse["totals"][number];
export type Account = StatementResponse["accounts"][number];
export type Entry = Account["entries"][number];

/** As in the API. */
export const canSeeDebts = (roles: readonly Role[]) => roles.some((role) => role !== "warehouse");

export const PAYMENTS_PATH = "/collections/payments";
export const PENDING_REFUNDS_PATH = "/collections/pending-refunds";
export const REFUNDS_PATH = "/collections/refunds";

export const statementPath = (customerId: string) => `/collections/debts/${customerId}`;

export const CURRENCY_NAMES: Record<Currency, string> = { PEN: "Soles", USD: "Dólares" };

/** By days since it was due, in the order of the columns. */
export const AGES = {
  notDue: "Por vencer",
  days1to30: "1 a 30 días",
  days31to60: "31 a 60 días",
  days61to90: "61 a 90 días",
  over90: "Más de 90 días",
} as const;

export type CollectionMethod = CollectionSummary["method"];
export const COLLECTION_METHODS: Record<CollectionMethod, string> = { ...METHODS, retention: "Retención" };

const namesOf = ({ documents }: Pick<Entry, "documents">) =>
  documents.map(({ series, number }) => `${series}-${number}`).join(", ");

/** `Factura F001-12`, `Cobro: Transferencia BCP 123` or `Nota de crédito FC01-3`. */
export function describeEntry(entry: Pick<Entry, "kind" | "documents" | "method" | "reference">): string {
  const [document] = entry.documents;
  // Only a collection has several.
  const name = document ? documentName(document) : "";
  if (entry.kind === "sale") return name;
  if (entry.kind === "credit") return document?.type.endsWith("credit_note") ? name : `Anulación: ${name}`;
  const method = entry.method ? COLLECTION_METHODS[entry.method] : "";
  return `Cobro: ${[method, entry.reference].filter(Boolean).join(" ")}`;
}

/** What the second line says: when a sale is due, what a collection paid, or what a credit does. */
export function explainEntry(entry: Pick<Entry, "kind" | "documents" | "dueDate" | "instalments">): string {
  if (entry.kind === "credit") return "Baja la deuda";
  if (entry.kind === "collection") return `Paga ${namesOf(entry)}`;
  const day = formatDate(entry.dueDate ?? "");
  const { instalments } = entry;
  return instalments && instalments > 1 ? `En ${instalments} cuotas, la última vence el ${day}` : `Vence el ${day}`;
}

/** `-450.00` as `450.00`: its column already says that it lowers the debt. */
export const withoutSign = (amount: string) => amount.replace(/^-/, "");

/** One sheet for each currency, so that nobody adds soles and dollars. */
export function statementSheets({ from, to, accounts }: Pick<StatementResponse, "from" | "to" | "accounts">) {
  const decimal = (value: string) => ({ type: "decimal", value }) as const;
  return accounts.map(
    ({ currency, opening, closing, entries }): XlsxSheet => ({
      name: CURRENCY_NAMES[currency],
      columns: [
        { header: "Fecha", width: 12 },
        { header: "Movimiento", width: 40 },
        { header: "Comprobantes", width: 28 },
        { header: "Cuotas", width: 8 },
        { header: "Vence (última cuota)", width: 20 },
        { header: "Venta", width: 14 },
        { header: "Abono", width: 14 },
        { header: "Saldo", width: 14 },
      ],
      rows: [
        [excelDate(from), "Saldo anterior", null, null, null, null, null, decimal(opening)],
        ...entries.map((entry) => [
          excelDate(entry.date),
          describeEntry(entry),
          namesOf(entry),
          entry.instalments,
          entry.dueDate && excelDate(entry.dueDate),
          entry.kind === "sale" ? decimal(entry.amount) : null,
          entry.kind === "sale" ? null : decimal(withoutSign(entry.amount)),
          decimal(entry.balance),
        ]),
        [excelDate(to), "Saldo final", null, null, null, null, null, decimal(closing)],
      ],
    }),
  );
}

/** A document that still owes, to pay it. */
export type UnpaidDocument = Pick<
  SalesDocumentSummary,
  "id" | "branchId" | "type" | "series" | "number" | "currency"
> & {
  payment: Pick<NonNullable<SalesDocumentSummary["payment"]>, "balance" | "nextDueDate">;
};

export const documentName = ({ type, series, number }: Pick<SalesDocumentSummary, "type" | "series" | "number">) =>
  `${type.endsWith("credit_note") ? "Nota de crédito" : type === "boleta" ? "Boleta" : "Factura"} ${series}-${number}`;

/** A payment is of one branch and one currency: the documents of each, first the ones due before. */
export function unpaidAccounts<T extends UnpaidDocument>(documents: readonly T[]) {
  const accounts = new Map<string, { branchId: string; currency: Currency; documents: T[] }>();
  const sorted = [...documents].sort(
    (a, b) =>
      (a.payment.nextDueDate ?? "").localeCompare(b.payment.nextDueDate ?? "") ||
      a.series.localeCompare(b.series) ||
      a.number - b.number,
  );
  for (const document of sorted) {
    const { branchId, currency } = document;
    const key = `${branchId} ${currency}`;
    const account = accounts.get(key) ?? { branchId, currency, documents: [] };
    account.documents.push(document);
    accounts.set(key, account);
  }
  return [...accounts].map(([key, account]) => ({ key, ...account }));
}

/** Anything that is still owed. */
export type Owed = { id: string; payment: { balance: string } };

export const owedOf = (documents: readonly Owed[]) => toAmount(sum(documents.map(({ payment }) => payment.balance)));

/** Money received, on the documents in their order: each one is paid whole before the next. */
export function spreadPayment(received: string, documents: readonly Owed[], currency: Currency) {
  let rest = decimal(parseAmount(received, "amount", currency) ?? "0");
  const amounts: Record<string, string> = {};
  for (const { id, payment } of documents) {
    const part = rest.gt(payment.balance) ? decimal(payment.balance) : rest;
    if (part.gt("0")) amounts[id] = toAmount(part);
    rest = rest.minus(part);
  }
  return amounts;
}

/** What the amounts typed for each document add up to. What is not an amount yet counts as nothing. */
export const totalOf = (amounts: Readonly<Record<string, string>>, currency: Currency) =>
  toAmount(sum(Object.values(amounts).map((amount) => parseAmount(amount, "amount", currency) ?? "0")));

export interface PaymentTyped {
  method: CollectionMethod | "";
  reference: string;
  receivedDate: string;
  received: string;
  /** By document, as typed. */
  amounts: Readonly<Record<string, string>>;
}

/** What changes between being paid and paying. */
export const COLLECTING = {
  howMuch: "Escribe cuánto recibiste.",
  owes: "Debe",
  tooMuch: "Es más de lo que debe",
  spread: "En los comprobantes repartiste",
  tooMany: (count: number) =>
    `Paga ${count} comprobantes y cada cobro puede tener ${MAX_DOCUMENTS}. Regístralo en partes.`,
};

/** Checks how a payment is spread over what is owed. What is wrong, by debt or in the `total`. */
export function checkAmounts(
  total: string,
  amounts: PaymentTyped["amounts"],
  { currency, debts, words }: { currency: Currency; debts: readonly Owed[]; words: typeof COLLECTING },
) {
  const errors: Record<string, string> = {};
  const paid: { id: string; amount: string }[] = [];
  for (const { id, payment } of debts) {
    const typed = amounts[id]?.trim();
    if (!typed) continue;
    const amount = parseAmount(typed, "amount", currency);
    if (amount === null) errors[id] = "Escribe un monto válido.";
    else if (decimal(amount).gt(payment.balance)) {
      errors[id] = `${words.owes} ${formatMoney(payment.balance, currency)}.`;
    } else if (decimal(amount).gt("0")) paid.push({ id, amount });
  }
  const read = parseAmount(total, "amount", currency);
  let wrong: string | undefined;
  if (!read && total) wrong = "Escribe un monto válido, como 120.50.";
  else if (!read || decimal(read).eq("0")) wrong = words.howMuch;
  else if (decimal(read).gt(owedOf(debts))) wrong = `${words.tooMuch}: ${formatMoney(owedOf(debts), currency)}.`;
  else if (Object.keys(errors).length === 0 && !decimal(totalOf(amounts, currency)).eq(read)) {
    wrong = `${words.spread} ${formatMoney(totalOf(amounts, currency), currency)}.`;
  } else if (paid.length > MAX_DOCUMENTS) wrong = words.tooMany(paid.length);
  return { errors, wrong, paid };
}

/** Checks a payment as the API will. What is wrong, by field or document; or what to send. */
export function checkCollection(
  { method, reference, receivedDate, received, amounts }: PaymentTyped,
  {
    customerId,
    currency,
    documents,
    today,
  }: { customerId: string; currency: Currency; documents: readonly UnpaidDocument[]; today: string },
): { errors: Record<string, string>; request: RecordCollectionRequest | null } {
  const { errors, wrong, paid } = checkAmounts(received, amounts, { currency, debts: documents, words: COLLECTING });
  if (wrong) errors.received = wrong;
  if (!method) errors.method = "Elige cómo te pagó.";
  if (!isIsoDate(receivedDate)) errors.receivedDate = "Escribe la fecha.";
  else if (receivedDate > today) errors.receivedDate = "No puede ser futura.";
  if (!method || Object.keys(errors).length > 0) return { errors, request: null };
  // Hidden for cash, though it was typed for another method.
  const note = method === "cash" ? "" : reference.trim();
  return {
    errors,
    request: {
      ...{ customerId, method, receivedDate, ...(note ? { reference: note } : {}) },
      documents: paid.map(({ id, amount }) => ({ documentId: id, amount })),
    },
  };
}
/** As in the API. */
const MAX_DOCUMENTS = 100;

export type RefundMethod = RecordRefundRequest["method"];

export interface RefundTyped {
  amount: string;
  date: string;
  method: RefundMethod | "";
  reference: string;
}

/** Checks a refund as the API will. What is wrong, by field; or what to send. */
export function checkRefund(
  { amount, date, method, reference }: RefundTyped,
  { creditId, currency, pending, soldDate }: Pick<PendingRefund, "creditId" | "currency" | "pending" | "soldDate">,
  today: string,
): { errors: { amount?: string; date?: string; method?: string }; request: RecordRefundRequest | null } {
  const errors: { amount?: string; date?: string; method?: string } = {};
  const money = parseAmount(amount, "amount", currency);
  if (!money && amount) errors.amount = "Escribe un monto válido, como 120.50.";
  else if (!money || decimal(money).eq("0")) errors.amount = "Escribe cuánto devuelves.";
  else if (decimal(money).gt(pending)) {
    errors.amount = `Es más de lo que falta devolver: ${formatMoney(pending, currency)}.`;
  }
  if (!method) errors.method = "Elige cómo lo devuelves.";
  if (!isIsoDate(date)) errors.date = "Escribe la fecha.";
  else if (date > today) errors.date = "No puede ser futura.";
  else if (date < soldDate) errors.date = `La venta fue el ${formatDate(soldDate)}.`;
  if (!money || !method || Object.keys(errors).length > 0) return { errors, request: null };
  const note = method === "cash" ? "" : reference.trim();
  return { errors, request: { creditId, amount: money, method, refundedDate: date, ...(note && { reference: note }) } };
}
