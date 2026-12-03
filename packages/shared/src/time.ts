/**
 * Business time helpers. Stores operate in America/Lima, which is UTC-5 all
 * year (no DST), so a fixed offset is exact and avoids depending on the ICU
 * time zone data of each runtime.
 */
export const LIMA_TIME_ZONE = "America/Lima";
export const LIMA_UTC_OFFSET = "-05:00";
export const LIMA_UTC_OFFSET_MINUTES = -300;

const OFFSET_MS = LIMA_UTC_OFFSET_MINUTES * 60_000;
const DAY_MS = 86_400_000;
const LIMA_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses `YYYY-MM-DD` as the instant that day starts in Lima. */
function startOfLimaDay(day: string): Date {
  const match = LIMA_DATE_PATTERN.exec(day);
  if (!match) throw new RangeError(`Invalid Lima date "${day}", expected YYYY-MM-DD`);
  const [, y, m, d] = match.map(Number) as [number, number, number, number];
  const utcMidnight = Date.UTC(y, m - 1, d);
  // Date.UTC normalizes overflow (e.g. 2026-02-31); reject it instead.
  const check = new Date(utcMidnight);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    throw new RangeError(`Invalid Lima date "${day}"`);
  }
  return new Date(utcMidnight - OFFSET_MS);
}

/**
 * Converts an inclusive range of Lima days to UTC instants.
 * `end` is exclusive: the start of the day after `to`.
 */
export function limaDayRange(from: string, to: string): { start: Date; end: Date } {
  const start = startOfLimaDay(from);
  const end = new Date(startOfLimaDay(to).getTime() + DAY_MS);
  if (end <= start) throw new RangeError(`Range end "${to}" is before start "${from}"`);
  return { start, end };
}

/** Date with its UTC fields holding the Lima wall-clock time. */
function limaWallClock(date: Date | string | number): Date {
  return new Date(new Date(date).getTime() + OFFSET_MS);
}

const pad = (value: number) => String(value).padStart(2, "0");

/** Lima calendar day as `YYYY-MM-DD`. */
export function toLimaDateString(date: Date | string | number): string {
  const wall = limaWallClock(date);
  return `${wall.getUTCFullYear()}-${pad(wall.getUTCMonth() + 1)}-${pad(wall.getUTCDate())}`;
}

/** Lima date and time as printed on tickets and shown in the UI: `dd/mm/yyyy HH:mm`. */
export function formatLimaDateTime(date: Date | string | number): string {
  const wall = limaWallClock(date);
  return `${pad(wall.getUTCDate())}/${pad(wall.getUTCMonth() + 1)}/${wall.getUTCFullYear()} ${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}`;
}

/** Excel serial date (days since 1899-12-30) of the Lima wall-clock time. */
export function toLimaExcelSerial(date: Date | string | number): number {
  return limaWallClock(date).getTime() / DAY_MS + 25_569;
}
