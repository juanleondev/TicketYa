import { describe, expect, it } from "vitest";
import { formatMoney, formatPurchase, formatTerm, numberToFind } from "./purchases";

describe("purchases", () => {
  it("writes the amounts in their currency", () => {
    expect(formatMoney("1500.50", "PEN").replace(/\s/g, " ")).toBe("S/ 1,500.50");
    expect(formatMoney("1500.50", "USD").replace(/\s/g, " ")).toBe("US$ 1,500.50");
  });

  it("names a document, also when it is not complete", () => {
    expect(formatPurchase({ documentType: "factura", series: "F001", number: "12" })).toBe("Factura F001-12");
    expect(formatPurchase({ documentType: "other", series: null, number: "A-7" })).toBe("Otro documento A-7");
    expect(formatPurchase({ documentType: "boleta", series: null, number: null })).toBe("Boleta sin número");
    expect([0, 1, 30].map(formatTerm)).toEqual(["Al contado", "1 día", "30 días"]);
  });

  it.each([
    ["F001-00012", "12"],
    ["f001 - 12", "12"],
    ["00012", "12"],
    ["guia-a7", "GUIA-A7"],
    ["ñ", null],
    ["", null],
  ])("looks for %s as %s", (text, number) => {
    expect(numberToFind(text)).toBe(number);
  });
});
