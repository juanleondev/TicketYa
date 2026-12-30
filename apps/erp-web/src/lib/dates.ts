import { toLimaExcelSerial } from "@ticketya/shared";

/** Whether it is a day of the calendar, written `YYYY-MM-DD`, between 1900 and 2100. */
export function isIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match || value < "1900" || value > "2100-12-31") return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * What people type (`5/3/26`, `05-03-2026`, `050326`), always day first, as `YYYY-MM-DD`. Null when
 * it is not a date, and never a guess.
 */
export function parseDate(text: string): string | null {
  const match =
    /^(\d{1,2})[/\-. ](\d{1,2})[/\-. ](\d{4}|\d{2})$/.exec(text.trim()) ??
    /^(\d{2})(\d{2})(\d{4}|\d{2})$/.exec(text.trim());
  if (!match) return null;
  const [, day = "", month = "", year = ""] = match;
  const iso = `${year.length === 2 ? `20${year}` : year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  return isIsoDate(iso) ? iso : null;
}

/** `2026-03-05` as `05/03/2026`. Anything else stays as it is. */
export function formatDate(value: string): string {
  return isIsoDate(value) ? value.split("-").reverse().join("/") : value;
}

/** For Excel, as a date that can be sorted and filtered. */
export const excelDate = (day: string) =>
  ({ type: "date", value: toLimaExcelSerial(`${day}T00:00:00-05:00`) }) as const;
