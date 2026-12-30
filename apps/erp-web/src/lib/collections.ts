import type { AgingResponse, StatementResponse } from "@ticketya/erp-api/schemas/receivables";
import type { Role } from "@ticketya/erp-api/session";
import type { XlsxSheet } from "@ticketya/shared/xlsx";
import type { Currency } from "./amounts";
import { excelDate, formatDate } from "./dates";
import { METHODS } from "./payment";

export type Debtor = AgingResponse["debtors"][number];
export type Aging = AgingResponse["totals"][number];
export type Account = StatementResponse["accounts"][number];
export type Entry = Account["entries"][number];

/** As in the API. */
export const canSeeDebts = (roles: readonly Role[]) => roles.some((role) => role !== "warehouse");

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

const COLLECTION_METHODS: Record<NonNullable<Entry["method"]>, string> = { ...METHODS, retention: "Retención" };

const namesOf = ({ documents }: Pick<Entry, "documents">) =>
  documents.map(({ series, number }) => `${series}-${number}`).join(", ");

/** `Factura F001-12`, `Cobro: Transferencia BCP 123` or `Nota de crédito FC01-3`. */
export function describeEntry(entry: Pick<Entry, "kind" | "documents" | "method" | "reference">): string {
  const type = entry.documents[0]?.type;
  const name = `${type?.endsWith("credit_note") ? "Nota de crédito" : type === "boleta" ? "Boleta" : "Factura"} ${namesOf(entry)}`;
  if (entry.kind === "sale") return name;
  if (entry.kind === "credit") return type?.endsWith("credit_note") ? name : `Anulación: ${name}`;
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
