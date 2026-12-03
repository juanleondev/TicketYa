import { describe, expect, it } from "vitest";
import { newId } from "./ids";
import { computeSaleNoteTotals, formatSaleNoteNumber } from "./sale-note";
import { type SaleNoteInput, saleNoteInputSchema } from "./schemas/sale-note";

function buildNote(overrides: Partial<SaleNoteInput> = {}): SaleNoteInput {
  return {
    id: newId(),
    storeId: "store_1",
    registerId: "register_1",
    series: "NV01",
    number: 1,
    sellerId: "user_1",
    items: [
      { id: newId(), productId: "product_1", description: "Tubo PVC 1/2", quantity: 2, unitPrice: 1050, discount: 0 },
      { id: newId(), productId: null, description: "Pieza sin registrar", quantity: 1, unitPrice: 500, discount: 100 },
    ],
    payments: [
      { id: newId(), paymentMethodId: "cash", amount: 2000 },
      { id: newId(), paymentMethodId: "yape", amount: 500, reference: "123456" },
    ],
    discount: 0,
    issuedAt: "2026-12-02T10:00:00-05:00",
    ...overrides,
  };
}

describe("computeSaleNoteTotals", () => {
  it("adds line amounts and subtracts item and note discounts", () => {
    const totals = computeSaleNoteTotals(
      [
        { quantity: 2, unitPrice: 1050, discount: 0 },
        { quantity: 1, unitPrice: 500, discount: 100 },
      ],
      50,
    );
    expect(totals).toEqual({ subtotal: 2600, itemsDiscount: 100, noteDiscount: 50, total: 2450 });
  });

  it("rounds fractional quantities to the nearest cent", () => {
    expect(computeSaleNoteTotals([{ quantity: 1.333, unitPrice: 999, discount: 0 }]).total).toBe(1332);
  });
});

describe("saleNoteInputSchema", () => {
  it("accepts a note with mixed payments that match the total", () => {
    expect(saleNoteInputSchema.safeParse(buildNote()).success).toBe(true);
  });

  it("rejects payments that do not add up to the total", () => {
    const note = buildNote({ payments: [{ id: newId(), paymentMethodId: "cash", amount: 100 }] });
    const result = saleNoteInputSchema.safeParse(note);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["payments"]);
  });

  it("requires payments whenever the note has a total", () => {
    const result = saleNoteInputSchema.safeParse(buildNote({ payments: [] }));
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["payments"]);
  });

  it("allows a fully discounted note without payments", () => {
    expect(saleNoteInputSchema.safeParse(buildNote({ payments: [], discount: 2500 })).success).toBe(true);
  });
});

describe("formatSaleNoteNumber", () => {
  it("pads the correlative to 8 digits", () => {
    expect(formatSaleNoteNumber("NV01", 123)).toBe("NV01-00000123");
  });
});
