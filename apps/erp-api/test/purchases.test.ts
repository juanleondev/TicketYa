import { describe, expect, it } from "vitest";
import { purchaseAmounts, returnedAmounts, savePurchaseRequestSchema } from "../src/schemas/purchases";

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

describe("returnedAmounts", () => {
  const purchase = { base: "90.00", taxableBase: "67.50", igv: "12.16" };
  const lines = (nails: string, pipes: string) => [
    { ...line("10", "7.5"), returned: nails },
    { ...line("2.5", "10", "exempt"), returned: pipes },
  ];

  it.each([
    ["everything", "10", "2.5", purchase],
    ["nothing", "0", "0", { base: "0.00", taxableBase: "0.00", igv: "0.00" }],
    ["a part", "4", "0.5", { base: "31.50", taxableBase: "27.00", igv: "4.86" }],
    ["only what has no IGV", "0", "1", { base: "9.00", taxableBase: "0.00", igv: "0.00" }],
  ])("%s", (_name, nails, pipes, expected) => {
    expect(returnedAmounts(purchase, lines(nails, pipes))).toEqual(expected);
  });

  it("rounds the total once, like price × units", () => {
    const four = { base: "3.39", taxableBase: "3.39", igv: "0.61" };
    const half = returnedAmounts(four, [{ ...line("4", "0.8474576"), returned: "2" }]);
    expect(half).toEqual({ base: "1.69", taxableBase: "1.69", igv: "0.31" });
  });

  it("what pays IGV is never more than the whole", () => {
    const mixed = [
      { ...line("10", "1"), returned: "6" },
      { ...line("5", "2.5", "exempt"), returned: "0" },
    ];
    const { base, taxableBase } = returnedAmounts({ base: "21.50", taxableBase: "9.56", igv: "1.72" }, mixed);
    expect(taxableBase).toBe(base);
  });

  it("free goods give nothing back", () => {
    const nothing = { base: "0.00", taxableBase: "0.00", igv: "0.00" };
    expect(returnedAmounts(nothing, [{ ...line("3", "0"), returned: "3" }])).toEqual(nothing);
  });
});
