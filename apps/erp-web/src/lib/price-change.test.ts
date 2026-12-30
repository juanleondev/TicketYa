import type { Product } from "@ticketya/erp-api/schemas/products";
import { expect, test } from "vitest";
import { InputError } from "./api";
import { parsePriceRule, previewPrices } from "./price-change";

const product = (listPrice: string | null, minPrice: string | null = null) =>
  ({ id: `${listPrice}/${minPrice}`, listPrice, minPrice }) as Product;
const list = (price: string, typed: string, { direction = "up", rounding = "0.01" } = {}) => {
  const { changes } = previewPrices([product(price)], parsePriceRule(direction, typed, rounding));
  return changes[0]?.after.listPrice;
};

test("raises and lowers by a percentage, exactly and rounding halves up", () => {
  expect(list("100.00", "5")).toBe("105.00");
  expect(list("100.00", "12.5", { direction: "down" })).toBe("87.50");
  // 1.05 × 1.10 = 1.155, which is 1.15 as a float.
  expect(list("1.05", "10")).toBe("1.16");
  expect(list("999999999.99", "0.01", { direction: "down" })).toBe("999899999.99");
});

test("rounds to what was chosen", () => {
  // 10.55 × 1.05 = 11.0775
  const after = (rounding: string) => list("10.55", "5", { rounding });
  expect(["0.01", "0.10", "0.50", "1.00"].map(after)).toEqual(["11.08", "11.10", "11.00", "11.00"]);
});

test("rounding never raises what goes down, nor the other way around", () => {
  const sol = { rounding: "1.00" };
  expect(list("1.40", "5", sol)).toBeUndefined();
  expect(list("1.60", "5", { ...sol, direction: "down" })).toBeUndefined();
  // Of the two prices, only the one that can: 10.30 plus 1% is 10.40, which is 10.
  const { changes } = previewPrices([product("10.60", "10.30")], parsePriceRule("up", "1", "1.00"));
  expect(changes[0]?.after).toEqual({ listPrice: "11.00", minPrice: "10.30" });
});

test("the minimum price moves too, also without a list price", () => {
  const { changes } = previewPrices([product("10.40", "9.00"), product(null, "8")], parsePriceRule("up", "10", "0.10"));
  expect(changes.map(({ after }) => after)).toEqual([
    { listPrice: "11.40", minPrice: "9.90" },
    { listPrice: null, minPrice: "8.80" },
  ]);
});

test("tells apart what does not change", () => {
  const rows = [product(null), product("0.40"), product("5.00"), product("5.00", "0.30"), product("20.00")];
  const preview = previewPrices(rows, parsePriceRule("down", "5", "1.00"));
  expect(preview).toMatchObject({
    unpriced: [rows[0]],
    impossible: [rows[1], rows[3]],
    same: [rows[2]],
    changes: [{ product: rows[4], after: { listPrice: "19.00" } }],
  });
  const huge = previewPrices([product("999999999.99")], parsePriceRule("up", "5", "0.01"));
  expect(huge.impossible).toHaveLength(1);
});

test("rejects what is not a percentage", () => {
  for (const typed of ["", "0", "0.00", "-5", "5%", "abc", "1.234", "1000.01"]) {
    expect(() => parsePriceRule("up", typed, "0.01"), typed).toThrow(InputError);
  }
  expect(() => parsePriceRule("down", "100", "0.01")).toThrow(InputError);
  expect(parsePriceRule("down", "99.99", "0.01").percentage).toBe("0.01");
  expect(parsePriceRule("up", "1,000", "0.01").percentage).toBe("1100");
});
