import { describe, expect, it } from "vitest";
import { formatLimaDateTime, limaDayRange, toLimaDateString, toLimaExcelSerial } from "./time";

describe("limaDayRange", () => {
  it("covers whole Lima days with an exclusive end", () => {
    const { start, end } = limaDayRange("2026-12-01", "2026-12-02");
    expect(start.toISOString()).toBe("2026-12-01T05:00:00.000Z");
    expect(end.toISOString()).toBe("2026-12-03T05:00:00.000Z");
  });

  it("handles a single day and month boundaries", () => {
    const { start, end } = limaDayRange("2026-12-31", "2026-12-31");
    expect(start.toISOString()).toBe("2026-12-31T05:00:00.000Z");
    expect(end.toISOString()).toBe("2027-01-01T05:00:00.000Z");
  });

  it.each([
    ["2026-12-1", "2026-12-02"],
    ["2026-02-30", "2026-03-01"],
    ["2026-12-03", "2026-12-02"],
  ])("rejects %s..%s", (from, to) => {
    expect(() => limaDayRange(from, to)).toThrow(RangeError);
  });
});

describe("toLimaDateString", () => {
  it("returns the Lima calendar day, which lags UTC by five hours", () => {
    expect(toLimaDateString(new Date("2026-12-02T04:59:59Z"))).toBe("2026-12-01");
    expect(toLimaDateString("2026-12-02T05:00:00Z")).toBe("2026-12-02");
  });
});

describe("formatLimaDateTime", () => {
  it("formats as dd/mm/yyyy HH:mm in Lima time", () => {
    expect(formatLimaDateTime("2026-12-02T15:07:00Z")).toBe("02/12/2026 10:07");
    expect(formatLimaDateTime(new Date("2027-01-01T03:30:00Z"))).toBe("31/12/2026 22:30");
  });
});

describe("toLimaExcelSerial", () => {
  it("converts to days since 1899-12-30 in Lima wall-clock time", () => {
    // 2026-12-02 00:00 Lima = 46358 in Excel; noon adds half a day.
    expect(toLimaExcelSerial("2026-12-02T05:00:00Z")).toBe(46358);
    expect(toLimaExcelSerial("2026-12-02T17:00:00Z")).toBe(46358.5);
  });
});
