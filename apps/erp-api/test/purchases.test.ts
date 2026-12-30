import { describe, expect, it } from "vitest";
import { purchaseAmounts, savePurchaseRequestSchema } from "../src/schemas/purchases";

const line = (quantity: string, unitCost: string, igvType: "taxed" | "exempt" | "unaffected" = "taxed") => ({
  quantity,
  unitCost,
  igvType,
});

describe("purchaseAmounts", () => {
  it.each([
    [
      "rounds once, at the end",
      [line("3", "0.3333333"), line("3", "0.3333333")],
      "0",
      ["2.00", "2.00", "0.36", "2.36"],
    ],
    ["takes the discount off before the IGV", [line("10", "10")], "10", ["90.00", "90.00", "16.20", "106.20"]],
    [
      "shares the discount with what pays no IGV",
      [line("1", "75"), line("1", "25", "exempt")],
      "10",
      ["90.00", "67.50", "12.15", "102.15"],
    ],
    ["without IGV", [line("2", "5", "unaffected")], "0", ["10.00", "0.00", "0.00", "10.00"]],
    ["free goods", [line("2", "0")], "0", ["0.00", "0.00", "0.00", "0.00"]],
    ["a discount of everything", [line("2", "5")], "10", ["0.00", "0.00", "0.00", "0.00"]],
  ])("%s", (_name, lines, discount, [base, taxableBase, igv, total]) => {
    expect(purchaseAmounts(lines, discount, "18.00")).toMatchObject({ base, taxableBase, igv, total });
  });
});

it("writes a supplier's document always the same way", () => {
  const parse = (series: string, number: string) => {
    const draft = { draft: true, warehouseId: "01900000-0000-7000-8000-000000000111", lines: [], series, number };
    const { data } = savePurchaseRequestSchema.safeParse(draft);
    return data && [data.series, data.number];
  };
  expect(parse(" f001 ", "00001234")).toEqual(["F001", "1234"]);
  expect(parse("1", "0")).toEqual(["0001", "0"]);
  expect(parse("00001", "a-01")).toEqual(["0001", "A-01"]);
  expect(parse("F-1", "1")).toBeUndefined();
  expect(parse("F001", "1 2")).toBeUndefined();
});
