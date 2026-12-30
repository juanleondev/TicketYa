import type { Party } from "@ticketya/erp-api/schemas/parties";
import type { IssueSalesDocumentRequest } from "@ticketya/erp-api/schemas/sales-documents";
import { decimal, sum, toAmount } from "@ticketya/erp-db/decimal";
import type { PaymentMethodKind } from "@ticketya/shared";
import { type Currency, formatMoney, parseAmount } from "./amounts";
import { formatDate, isIsoDate } from "./dates";

type PaymentRequest = IssueSalesDocumentRequest["payment"];

export const METHODS: Record<PaymentMethodKind, string> = {
  cash: "Efectivo",
  wallet: "Billetera digital",
  card: "Tarjeta",
  transfer: "Transferencia",
  other: "Otro",
};
/** How a debt can be paid later: the customer may pay a part of the IGV to SUNAT in the seller's name. */
export const COLLECTION_METHODS: Record<PaymentMethodKind | "retention", string> = {
  ...METHODS,
  retention: "Retención",
};
export const CONDITIONS = { cash: "Al contado", credit: "Al crédito" } as const;
export const MAX_PAYMENTS = 10;
export const MAX_INSTALMENTS = 36;

export interface DraftPayment {
  key: string;
  method: PaymentMethodKind;
  /** As typed. Not used while there is only one: it pays everything. */
  amount: string;
  reference: string;
}
export interface DraftInstalment {
  key: string;
  amount: string;
  dueDate: string;
}

/** How a sale is paid, as it was typed. Changing the condition keeps what the other one had. */
export interface PaymentDraft {
  condition: keyof typeof CONDITIONS;
  payments: DraftPayment[];
  /** Empty: those of the customer. */
  days: string;
  /** Empty: all at once, after `days`. */
  instalments: DraftInstalment[];
}

export const newPayment = (amount = "", method: PaymentMethodKind = "cash"): DraftPayment => ({
  key: crypto.randomUUID(),
  method,
  amount,
  reference: "",
});

export const EMPTY_PAYMENT: PaymentDraft = {
  condition: "cash",
  payments: [{ key: "first", method: "cash", amount: "", reference: "" }],
  days: "",
  instalments: [],
};

export const isUntouched = (payment: PaymentDraft) => JSON.stringify(payment) === JSON.stringify(EMPTY_PAYMENT);

/** The amounts were in the other currency. */
export const withoutAmounts = (payment: PaymentDraft): PaymentDraft => ({
  ...payment,
  payments: payment.payments.map((row) => ({ ...row, amount: "" })),
  instalments: payment.instalments.map((row) => ({ ...row, amount: "" })),
});

export const addDays = (day: string, days: number) =>
  new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);

const positive = (text: string, currency: Currency) => {
  const amount = parseAmount(text, "amount", currency);
  return amount && Number(amount) > 0 ? amount : null;
};
const addUp = (rows: readonly { amount: string }[], currency: Currency) =>
  sum(rows.map(({ amount }) => positive(amount, currency) ?? "0"));

/** What is still to be assigned, to propose it. Empty when it is nothing. */
export function remaining(total: string, rows: readonly { amount: string }[], currency: Currency): string {
  const rest = decimal(total).minus(addUp(rows, currency));
  return rest.gt("0") ? toAmount(rest) : "";
}

/** Equal instalments, with the céntimos left in the last one, spread over the days the customer has. */
export function spread(total: string, count: number, today: string, term: number): DraftInstalment[] {
  const each = decimal(total).div(String(count)).round(2, 0);
  return Array.from({ length: count }, (_, index) => ({
    key: crypto.randomUUID(),
    amount: toAmount(index === count - 1 ? decimal(total).minus(each.times(String(count - 1))) : each),
    dueDate: addDays(today, Math.max(index + 1, Math.floor((term * (index + 1)) / count))),
  }));
}

export interface CheckedPayment {
  /** About the whole payment. */
  error?: string;
  days?: string;
  /** What is wrong with each row, by its key. */
  rows: Record<string, { amount?: string; dueDate?: string }>;
  request: PaymentRequest | null;
  /** `Al contado, Efectivo`. */
  summary: string;
}

/** Checks it as the API will. Only the API knows what the customer owes, and so if this sale fits in the limit. */
export function checkPayment(
  payment: PaymentDraft,
  {
    total,
    currency,
    customer,
    today,
  }: {
    total: string | null;
    currency: Currency;
    customer: Pick<Party, "name" | "paymentTermDays" | "creditLimit"> | null;
    today: string;
  },
): CheckedPayment {
  const rows: CheckedPayment["rows"] = {};
  const amountOf = (row: { key: string; amount: string }) => {
    const amount = positive(row.amount, currency);
    if (!amount) rows[row.key] = { ...rows[row.key], amount: "Escribe el monto." };
    return amount ?? "0";
  };
  const mismatch = (what: string, list: readonly { amount: string }[]) => {
    if (!total || Object.keys(rows).length > 0) return undefined;
    const added = toAmount(addUp(list, currency));
    return decimal(added).eq(total)
      ? undefined
      : `${what} suman ${formatMoney(added, currency)} y el total es ${formatMoney(total, currency)}.`;
  };
  const answer = (
    summary: string,
    request: PaymentRequest,
    errors: { error?: string; days?: string } = {},
  ): CheckedPayment => ({
    ...errors,
    rows,
    summary,
    request: errors.error || errors.days || Object.keys(rows).length > 0 ? null : request,
  });

  if (payment.condition === "cash") {
    const several = payment.payments.length > 1;
    const payments = payment.payments.map((row) => ({
      method: row.method,
      ...(several ? { amount: amountOf(row) } : {}),
      // Hidden for cash, though it was typed for another method.
      ...(row.method !== "cash" && row.reference.trim() ? { reference: row.reference.trim() } : {}),
    }));
    const names = [...new Set(payment.payments.map(({ method }) => METHODS[method]))].join(", ");
    return answer(
      `Al contado: ${names}`,
      { condition: "cash", payments },
      { error: several ? mismatch("Los pagos", payment.payments) : undefined },
    );
  }

  const nothing = { condition: "credit" } as const;
  if (!customer) return answer("Al crédito", nothing, { error: "Una venta al crédito necesita un cliente." });
  const { paymentTermDays: term } = customer;
  if (term === 0 || Number(customer.creditLimit) === 0) {
    return answer("Al crédito", nothing, {
      error: `${customer.name} no tiene crédito. El dueño o el contador puede dárselo.`,
    });
  }
  const last = addDays(today, term);
  if (payment.instalments.length === 0) {
    const typed = payment.days.trim();
    const days = typed ? Number(typed) : term;
    const wrong = !/^\d*$/.test(typed) || days < 1 || days > term;
    return answer(
      wrong ? "Al crédito" : `Al crédito, vence el ${formatDate(addDays(today, days))}`,
      { condition: "credit", ...(typed ? { days } : {}) },
      { days: wrong ? `De 1 a ${term} días.` : undefined },
    );
  }
  const instalments = payment.instalments.map((row, index) => {
    const before = payment.instalments[index - 1]?.dueDate ?? today;
    const amount = amountOf(row);
    const wrong = !isIsoDate(row.dueDate)
      ? "Escribe la fecha."
      : row.dueDate <= today
        ? "Debe ser después de hoy."
        : isIsoDate(before) && row.dueDate <= before
          ? "Debe ser después de la anterior."
          : row.dueDate > last
            ? `Como máximo el ${formatDate(last)}.`
            : undefined;
    if (wrong) rows[row.key] = { ...rows[row.key], dueDate: wrong };
    return { amount, dueDate: row.dueDate };
  });
  const until = instalments.at(-1)?.dueDate ?? "";
  return answer(
    `Al crédito en ${instalments.length} cuotas, hasta el ${formatDate(until)}`,
    { condition: "credit", instalments },
    { error: mismatch("Las cuotas", payment.instalments) },
  );
}
