import type { Party } from "@ticketya/erp-api/schemas/parties";
import type { Product } from "@ticketya/erp-api/schemas/products";
import { expect, test } from "vitest";
import {
  changeCurrency,
  checkDraft,
  type Draft,
  type DraftLine,
  EMPTY_DRAFT,
  freeLine,
  priceWarnings,
  productLine,
  stockLeft,
} from "./sales-document";

const NOW = { igvPercentage: "18.00", today: "2026-12-30" };
const product = (more: Partial<Product> = {}) =>
  ({
    id: "nail",
    name: "Clavo",
    igvType: "taxed",
    listPrice: "12.50",
    minPrice: "11.00",
    unit: { id: "u", name: "Unidad", sunatCode: "NIU" },
    ...more,
  }) as Product;
const party = (docType: Party["docType"], docNumber: string) =>
  ({ id: "p", docType, docNumber, name: "Ana", paymentTermDays: 0, creditLimit: "0.00" }) as Party;
const COMPANY = party("ruc", "20999999027");
const line = (more: Partial<DraftLine> = {}): DraftLine => ({ ...productLine(product(), "PEN"), ...more });
const draft = (more: Partial<Draft> = {}): Draft => ({ ...EMPTY_DRAFT, customer: COMPANY, lines: [line()], ...more });

test("works out the totals and what to send", () => {
  const free = { ...freeLine(), description: "  Corte ", unit: "ZZ" as const, unitPrice: "88" };
  const lines = [line({ quantity: "2" }), line({ product: product({ igvType: "exempt" }), unitPrice: "5" }), free];
  const checked = checkDraft(draft({ lines }), NOW);
  expect(checked.totals).toEqual({
    taxed: "95.76",
    exempt: "5.00",
    unaffected: "0.00",
    igv: "17.24",
    total: "118.00",
  });
  expect(checked.request).toEqual({
    type: "factura",
    customerId: "p",
    currency: "PEN",
    payment: { condition: "cash", payments: [{ method: "cash" }] },
    lines: [
      { productId: "nail", quantity: "2", unitPrice: "12.50" },
      { productId: "nail", quantity: "1", unitPrice: "5.00" },
      { description: "Corte", unit: "ZZ", quantity: "1", unitPrice: "88.00" },
    ],
  });
});

test("marks what is wrong in each line, and sends nothing", () => {
  const bad = line({ quantity: "0", unitPrice: "3,45" });
  const checked = checkDraft(draft({ lines: [line(), bad, { ...freeLine(), key: "free" }] }), NOW);
  expect(checked.lineErrors[bad.key]).toEqual({ quantity: "Cantidad no válida.", unitPrice: "Precio no válido." });
  expect(checked.lineErrors.free).toEqual({ description: "Escribe qué vendes.", unitPrice: "Escribe el precio." });
  expect(checked.request).toBeNull();
  // The others still add up.
  expect(checked.totals?.total).toBe("12.50");
  const tiny = line({ quantity: "0.001", unitPrice: "1" });
  expect(checkDraft(draft({ lines: [tiny] }), NOW).lineErrors[tiny.key]).toBeDefined();
  expect(checkDraft(draft({ lines: [] }), NOW).request).toBeNull();
});

test("asks for the customer when SUNAT does", () => {
  const error = (more: Partial<Draft>) => checkDraft(draft(more), NOW).customerError;
  expect(error({})).toBeUndefined();
  expect(error({ customer: null })).toBeDefined();
  expect(error({ customer: party("dni", "12345678") })).toContain("RUC");
  const boleta = { type: "boleta", customer: null } as const;
  expect(error(boleta)).toBeUndefined();
  expect(error({ ...boleta, lines: [line({ unitPrice: "700" })] })).toBeUndefined();
  expect(error({ ...boleta, lines: [line({ unitPrice: "700.01" })] })).toContain("S/ 700");
  expect(error({ ...boleta, currency: "USD" })).toBeDefined();
});

test("no price in soles is left in a document in dollars", () => {
  const typed = draft({ lines: [line({ unitPrice: "9" }), { ...freeLine(), unitPrice: "30" }] });
  const dollars = changeCurrency(typed, "USD");
  expect(dollars.lines.map(({ unitPrice }) => unitPrice)).toEqual(["", ""]);
  expect(changeCurrency(dollars, "PEN").lines.map(({ unitPrice }) => unitPrice)).toEqual(["12.50", ""]);
  expect(changeCurrency(typed, "PEN")).toBe(typed);
});

test("what is left of a product, adding up its lines", () => {
  const lines = [line({ quantity: "2.5" }), line({ quantity: "x" }), line({ quantity: "1" }), freeLine()];
  expect(stockLeft(lines, { nail: "3.0000", other: "1" })).toEqual({ nail: "-0.5000", other: "1.0000" });
});

test("warns of a low price only to who sees the cost", () => {
  const cheap = (
    unitPrice: string,
    more: Partial<Product> = {},
    roles: ("owner" | "sales")[] = ["owner"],
    rate = "1",
  ) =>
    priceWarnings(line({ unitPrice, product: product({ lastCostPen: "10.0000000", ...more }) }), {
      roles,
      igvPercentage: "18.00",
      currency: rate === "1" ? "PEN" : "USD",
      rate,
    });
  // 10 without IGV is 11.80 with it.
  expect(cheap("11.79")).toEqual(["Por debajo del costo"]);
  expect(cheap("11.80")).toEqual([]);
  expect(cheap("10.99")).toEqual(["Por debajo del costo", "Por debajo del precio mínimo"]);
  expect(cheap("10.99", { igvType: "exempt" })).toEqual(["Por debajo del precio mínimo"]);
  expect(cheap("3", {}, ["owner"], "4")).toEqual([]);
  expect(cheap("1", {}, ["sales"])).toEqual([]);
});
