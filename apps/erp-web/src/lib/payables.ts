import type { PayablesResponse } from "@ticketya/erp-api/schemas/payables";

export type Payable = PayablesResponse["payables"][number];

const DAY = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/** Days since it was due, if it is still owed. Zero when it is not late: what is due today is on time. */
export const daysLate = ({ dueDate, balance }: Pick<Payable, "dueDate" | "balance">, today: string) =>
  Number(balance) > 0 ? Math.max(0, daysBetween(dueDate, today)) : 0;

/** When it has to be paid, in words. Empty when the date says it all. */
export function explainDueDate(row: Pick<Payable, "dueDate" | "balance">, today: string): string {
  if (Number(row.balance) <= 0) return "";
  const late = daysLate(row, today);
  if (late > 0) return late === 1 ? "Venció ayer" : `Venció hace ${late} días`;
  const left = daysBetween(today, row.dueDate);
  if (left === 0) return "Vence hoy";
  if (left === 1) return "Vence mañana";
  return left <= 7 ? `Vence en ${left} días` : "";
}

/** What the filter "Estado" offers besides what is owed. */
export const STATUSES = { overdue: "Vencidas", settled: "Sin deuda", all: "Todas" };
