import { decimal, sum, toAmount } from "@ticketya/erp-db/decimal";
import { describe, expect, it } from "vitest";
import { splitIgv, withoutIgv } from "../src/lib/igv";

describe("splitIgv", () => {
  // Invented amounts, with the rules of the system being replaced: base = total / 1.18, IGV = total - base.
  it.each([
    ["118.00", "100.00", "18.00"],
    ["1.00", "0.85", "0.15"],
    ["12.50", "10.59", "1.91"],
    ["249.90", "211.78", "38.12"],
    ["99.99", "84.74", "15.25"],
    ["1234567.89", "1046243.97", "188323.92"],
    ["0.02", "0.01", "0.01"],
    // Rounding would leave it without IGV.
    ["0.06", "0.05", "0.01"],
    ["0.01", "0.00", "0.01"],
  ])("%s is %s plus %s", (total, value, igv) => {
    expect(splitIgv([total], "18.00")).toEqual([{ value, igv }]);
  });

  it("the base of the document is its total without IGV, however many lines it has", () => {
    // Each line by itself rounds 0.8475 up to 0.85: a hundred of them would be 25 céntimos off.
    const lines = splitIgv(Array(100).fill("1.00"), "18.00");
    expect(toAmount(sum(lines.map(({ value }) => value)))).toBe("84.75");
    expect(toAmount(sum(lines.map(({ igv }) => igv)))).toBe("15.25");
    expect(new Set(lines.map(({ value }) => value))).toEqual(new Set(["0.84", "0.85"]));
  });

  it("holds for any amounts and rates", () => {
    let seed = 7;
    const random = (max: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % max;
    };
    for (let round = 0; round < 400; round++) {
      const percentage = ["18.00", "10.50", "8.00"][random(3)] as string;
      const cents = Array.from({ length: 1 + random(60) }, () => 7 + random(random(2) ? 100_000 : 40));
      const totals = cents.map((value) => toAmount(decimal(String(value)).div("100")));
      const lines = splitIgv(totals, percentage);
      const base = sum(lines.map(({ value }) => value));
      const exact = withoutIgv(toAmount(sum(totals)), percentage);
      expect(base.minus(exact).abs().lte("0.005")).toBe(true);
      for (const [index, { value, igv }] of lines.entries()) {
        const total = totals[index] as string;
        expect(toAmount(sum([value, igv]))).toBe(total);
        expect(decimal(igv).gt("0")).toBe(true);
        expect(decimal(value).minus(withoutIgv(total, percentage)).abs().lt("0.01")).toBe(true);
      }
    }
  });

  it("without lines there is nothing to split", () => {
    expect(splitIgv([], "18.00")).toEqual([]);
  });
});
