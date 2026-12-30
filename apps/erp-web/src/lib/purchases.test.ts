import { describe, expect, it } from "vitest";
import { formatPurchase, formatTerm, isDocumentText } from "./purchases";

describe("purchases", () => {
  it("names a document, also when it is not complete", () => {
    expect(formatPurchase({ documentType: "factura", series: "F001", number: "12" })).toBe("Factura F001-12");
    expect(formatPurchase({ documentType: "other", series: null, number: "A-7" })).toBe("Otro documento A-7");
    expect(formatPurchase({ documentType: "boleta", series: null, number: null })).toBe("Boleta sin número");
    expect([0, 1, 30].map(formatTerm)).toEqual(["Al contado", "1 día", "30 días"]);
  });

  it("tells the text that may be a document", () => {
    const texts = ["F001-00012", "f001 - 12", "12", "A-7", "001-000123", "ñ", "", "-"];
    expect(texts.map(isDocumentText)).toEqual([true, true, true, true, true, false, false, false]);
  });
});
