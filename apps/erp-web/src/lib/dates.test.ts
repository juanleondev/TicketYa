import { expect, test } from "vitest";
import { formatDate, parseDate } from "./dates";

test("reads dates as people type them, day first", () => {
  for (const text of ["5/3/26", "05/03/2026", "5-3-2026", "5.3.26", " 05 03 2026 ", "050326", "05032026"]) {
    expect(parseDate(text)).toBe("2026-03-05");
  }
  expect(parseDate("29/2/2028")).toBe("2028-02-29");
});

test("never guesses", () => {
  for (const text of [
    "",
    "5/3",
    "5/3/2",
    "5/3/202",
    "31/2/2026",
    "29/2/2026",
    "3/13/2026",
    "0/1/2026",
    "5326",
    "31/12/9999",
    "1/1/0050",
    "ayer",
  ]) {
    expect(parseDate(text)).toBeNull();
  }
});

test("writes them day first, and leaves alone what is not a date", () => {
  expect(formatDate("2026-03-05")).toBe("05/03/2026");
  expect(formatDate("31/2/2026")).toBe("31/2/2026");
});
