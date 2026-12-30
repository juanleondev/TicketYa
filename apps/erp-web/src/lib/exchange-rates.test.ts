import { describe, expect, it } from "vitest";
import { parseRates } from "./exchange-rates";

describe("parseRates", () => {
  it("reads a comma as the decimal point", () => {
    expect(parseRates(" 3,446 ", "3.453")).toEqual({ buy: "3.446", sell: "3.453" });
    expect(parseRates("3.4", "3.4")).toEqual({ buy: "3.4", sell: "3.4" });
  });

  it("says when the sell rate is below the buy rate", () => {
    expect(() => parseRates("3.453", "3.446")).toThrow("La venta no puede ser menor que la compra.");
  });

  it.each([
    ["", "3.453"],
    ["3.446", ""],
    ["3.446", "0.9"],
    ["3.446", "34.53"],
    ["3.4467", "3.453"],
    ["34.46", "3.453"],
    ["3446", "3453"],
    ["1,234.5", "3.453"],
    ["tres", "3.453"],
  ])("rejects %s and %s", (buy, sell) => {
    expect(() => parseRates(buy, sell)).toThrow("así: 3.752");
  });
});
