import { describe, expect, it } from "vitest";
import {
  changeCurrency,
  checkPurchase,
  costChange,
  EMPTY_PURCHASE,
  type FormLine,
  type LineProduct,
  type PurchaseValues,
  totalsOf,
  valuesOfDraft,
} from "./purchase-form";

const ID = "01a2c614-091d-7124-856b-afd0eb447abe";
const nail: LineProduct = { id: ID, code: "000001", name: "Clavo", igvType: "taxed", unit: { name: "Caja" } };
const line = (change: Partial<FormLine> = {}): FormLine => ({
  key: "a",
  product: nail,
  quantity: "10",
  unitCost: "2.00",
  igvType: null,
  ...change,
});
const purchase = (change: Partial<PurchaseValues> = {}): PurchaseValues => ({
  ...EMPTY_PURCHASE,
  series: "f001",
  number: "00012",
  issueDate: "2026-12-01",
  payment: "cash",
  lines: [line()],
  ...change,
});
const check = (values: PurchaseValues, draft = false) =>
  checkPurchase(values, { draft, supplierId: ID, warehouseId: ID, today: "2026-12-30", igvRate: "18.00" });

describe("totals", () => {
  it("adds what can be read, with the discount and the IGV of the document", () => {
    const lines = [line(), line({ key: "b", unitCost: "" }), line({ key: "c", quantity: "x" })];
    expect(totalsOf(purchase({ lines, discount: "2" }), "18.00")).toMatchObject({
      gross: "20.00",
      igv: "2.75",
      total: "18.00",
      paid: 0.9,
    });
    expect(totalsOf(purchase({ igv: "3.06" }), "18.00")).toMatchObject({ calculatedIgv: "3.05", total: "20.01" });
    // What pays none is not reduced.
    const mixed = [line({ unitCost: "11.80" }), line({ key: "b", unitCost: "3", igvType: "exempt" })];
    expect(totalsOf(purchase({ lines: mixed }), "18.00")).toMatchObject({ igv: "18.00", total: "148.00" });
  });

  it("adds exactly what was typed, also when the IGV over the base is a céntimo away", () => {
    for (const [quantity, unitCost, total] of [
      ["1", "10.00", "10.00"],
      ["1200", "10.00", "12000.00"],
      ["3", "3.33", "9.99"],
      ["7", "0.035", "0.25"],
    ] as const) {
      const values = purchase({ lines: [line({ quantity, unitCost })] });
      expect(totalsOf(values, "18.00").total, unitCost).toBe(total);
    }
    const { request } = check(purchase({ lines: [line({ quantity: "1", unitCost: "10.00" })] }));
    expect(request).toMatchObject({ igv: "1.53", lines: [{ unitCost: "8.4745763" }] });
  });

  it("knows the total without the rate, but not its IGV, unless nothing pays it", () => {
    expect(totalsOf(purchase(), undefined)).toMatchObject({ total: "20.00", igv: null });
    expect(
      checkPurchase(purchase(), {
        draft: true,
        supplierId: ID,
        warehouseId: ID,
        today: "2026-12-30",
        igvRate: undefined,
      }).errors,
    ).toHaveProperty("issueDate");
    expect(totalsOf(purchase({ documentType: "other" }), undefined).total).toBe("20.00");
  });
});

describe("what is sent", () => {
  it("writes the document as the API and registers the IGV on the screen", () => {
    const { request, errors } = check(purchase());
    expect(errors).toEqual({});
    expect(request).toMatchObject({ series: "F001", number: "12", exchangeRate: null, discount: "0", igv: null });
    expect(request?.lines[0]?.unitCost).toBe("1.6949153");
    expect(request?.lines[0]?.igvType).toBe("taxed");
    expect(check(purchase({ documentType: "other", series: "" })).request?.lines[0]?.igvType).toBe("unaffected");
    expect(check(purchase(), true).request?.lines[0]?.igvType).toBeNull();
  });

  it("only takes the exchange rate in dollars, with a comma too", () => {
    expect(check(purchase({ exchangeRate: "3,752" })).request?.exchangeRate).toBeNull();
    expect(check(purchase({ exchangeRate: "3,752", currency: "USD" })).request?.exchangeRate).toBe("3.752");
    expect(check(purchase({ exchangeRate: "37", currency: "USD" })).errors).toHaveProperty("exchangeRate");
  });

  it("says how a cash purchase was paid, only when it is registered", () => {
    const paymentOf = (change: Partial<PurchaseValues>, draft = false) =>
      check(purchase(change), draft).request?.payment;
    expect(paymentOf({})).toEqual({ method: "cash", reference: null });
    expect(paymentOf({ payment: "card", reference: " Visa 1 " })).toEqual({ method: "card", reference: "Visa 1" });
    // Typed before changing the method, and hidden now.
    expect(paymentOf({ reference: "Visa 1" })).toEqual({ method: "cash", reference: null });
    expect(paymentOf({ payment: "unpaid" })).toBeNull();
    expect(paymentOf({ paymentTermDays: "30" })).toBeNull();
    expect(paymentOf({}, true)).toBeNull();
    expect(check(purchase({ payment: "" })).errors).toEqual({ payment: "Elige cómo la pagaste." });
    expect(check(purchase({ payment: "", paymentTermDays: "30" })).errors).toEqual({});
    expect(check(purchase({ payment: "" }), true).errors).toEqual({});
  });

  it("says what is wrong in each field", () => {
    const values = { ...EMPTY_PURCHASE, paymentTermDays: "x", lines: [line({ quantity: "0", unitCost: "" })] };
    expect(Object.keys(check(values).errors).sort()).toEqual(
      ["a.quantity", "a.unitCost", "issueDate", "number", "paymentTermDays", "series"].sort(),
    );
    expect(check({ ...EMPTY_PURCHASE }, true).errors).toEqual({});
    expect(check(purchase({ lines: [] })).errors).toHaveProperty("lines");
    expect(check(purchase({ issueDate: "2026-12-31" })).errors.issueDate).toBe("No puede ser futura.");
    expect(check(purchase({ discount: "21" })).errors).toHaveProperty("discount");
    expect(check(purchase({ igv: "3.10" })).errors).toEqual({});
    expect(check(purchase({ igv: "3.11" })).errors).toHaveProperty("igv");
  });
});

describe("a draft", () => {
  it("comes back as it was typed, though it is kept without IGV", () => {
    const lots = [
      [line({ quantity: "1", unitCost: "10.00" })],
      [
        line({ quantity: "3", unitCost: "17.90" }),
        line({ key: "b", quantity: "2.5", unitCost: "4.123456", igvType: "exempt" }),
      ],
      [line({ quantity: "9", unitCost: "0.99" }), line({ key: "b", unitCost: "" })],
    ];
    for (const lines of lots) {
      for (const discount of ["", "0.01", "0.10", "1", "3.33", "5.55", "7.77"]) {
        const { request } = check(purchase({ lines, discount }), true);
        if (!request) throw new Error("It must be valid");
        const saved = {
          ...request,
          total: null,
          lines: request.lines.map((one, index) => ({
            ...one,
            id: String(index),
            igvRate: (one.igvType ?? "taxed") === "taxed" ? "18.00" : "0",
          })),
        };
        const values = valuesOfDraft(saved as never, new Map([[ID, nail]]));
        expect([Number(values.discount), values.igv], discount).toEqual([Number(discount), ""]);
        expect(values.lines.map(({ unitCost }) => Number(unitCost))).toEqual(lines.map((one) => Number(one.unitCost)));
      }
    }
  });
});

describe("another currency", () => {
  it("reads again what was written with its symbol", () => {
    const { currency, lines } = changeCurrency(purchase({ lines: [line({ unitCost: "US$ 2.5" })] }), "USD");
    expect([currency, lines[0]?.unitCost]).toEqual(["USD", "2.50"]);
    expect(changeCurrency(purchase({ discount: "x" }), "USD").discount).toBe("x");
  });
});

describe("cost change", () => {
  const change = (cost: string, product: Partial<LineProduct>, more: object = {}) =>
    costChange(line({ unitCost: cost, product: { ...nail, ...product } }), {
      currency: "PEN",
      rate: null,
      paid: 1,
      ...more,
    })?.replace(/\s/g, " ");

  it("warns from 20%, up or down", () => {
    expect(change("2.40", { lastCostPen: "2.0000000" })).toBe("Subió 20%: el último costo fue S/ 2.00.");
    expect(change("1", { lastCostPen: "2.0000000" })).toBe("Bajó 50%: el último costo fue S/ 2.00.");
    expect(change("2.39", { lastCostPen: "2.0000000" })).toBeUndefined();
    expect(change("9", {})).toBeUndefined();
    expect(change("0", { lastCostPen: "2" })).toBeUndefined();
  });

  it("compares both with IGV", () => {
    const last = { lastCostPen: "2.0000000", lastCostIgvRate: "18.00" };
    expect(change("2.36", last)).toBeUndefined();
    expect(change("4.72", last)).toBe("Subió 100%: el último costo fue S/ 2.36.");
  });

  it("compares after the discount, and dollars with dollars", () => {
    expect(change("2.50", { lastCostPen: "2" }, { paid: 0.8 })).toBeUndefined();
    const usd = { currency: "USD", rate: "3.5" };
    expect(change("2", { lastCostPen: "5", lastCostUsd: "2" }, usd)).toBeUndefined();
    expect(change("2", { lastCostPen: "5" }, usd)).toContain("Subió 40%");
    expect(change("2", { lastCostPen: "5" }, { ...usd, rate: null })).toBeUndefined();
  });
});
