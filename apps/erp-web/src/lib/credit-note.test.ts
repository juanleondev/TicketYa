import type { CreditableResponse, SalesDocument } from "@ticketya/erp-api/schemas/sales-documents";
import { describe, expect, it } from "vitest";
import {
  type CreditNoteValues,
  checkCreditNote,
  creditableLines,
  creditNoteEffect,
  EMPTY_CREDIT_NOTE,
  reasonsFor,
} from "./credit-note";

const WAREHOUSE = "01900000-0000-7000-8000-000000000001";
const stock = { warehouseId: WAREHOUSE, quantity: "-3.0000" };
const payment = { condition: "credit", paid: "0.00", credited: "0.00", balance: "80.00" };
const document = {
  type: "factura",
  currency: "PEN",
  payment,
  lines: [
    { position: 1, productId: "nail", description: "Clavo", quantity: "3.0000", total: "10.00" },
    { position: 2, productId: null, description: "Corte", quantity: "1.0000", total: "50.00" },
    { position: 3, productId: "nail", description: "Clavo", quantity: "2.0000", total: "20.00" },
  ],
} as unknown as SalesDocument;
const creditable: CreditableResponse = {
  untouched: true,
  returnedAtRegister: false,
  pending: "0.00",
  lines: [
    { position: 1, quantity: "3.0000", total: "10.00", stock },
    { position: 2, quantity: "1.0000", total: "50.00", stock: null },
    { position: 3, quantity: "2.0000", total: "20.00", stock },
  ],
};
const lines = creditableLines(document, creditable);
const values = (more: Partial<CreditNoteValues>): CreditNoteValues => ({ ...EMPTY_CREDIT_NOTE, ...more });
const check = (more: Partial<CreditNoteValues>) => checkCreditNote(values(more), lines, "PEN");
const effect = (more: Partial<CreditNoteValues>, balance = "80.00", pending = "0.00", returnedAtRegister = false) =>
  creditNoteEffect(
    values(more),
    lines,
    { currency: "PEN", payment: { ...payment, balance } as SalesDocument["payment"] },
    { pending, returnedAtRegister },
  );

describe("reasonsFor", () => {
  it("offers what the API takes", () => {
    expect(reasonsFor({ type: "factura" }, { untouched: true }).sort()).toEqual(["01", "05", "06", "07", "09"]);
    expect(reasonsFor({ type: "factura" }, { untouched: false }).sort()).toEqual(["05", "07", "09"]);
    expect(reasonsFor({ type: "boleta" }, { untouched: true }).sort()).toEqual(["01", "06", "07"]);
    expect(reasonsFor({ type: "boleta" }, { untouched: false })).toEqual(["07"]);
  });
});

describe("checkCreditNote", () => {
  it("asks for a reason first", () => {
    expect(check({})).toEqual({ errors: { reasonCode: "Elige el motivo." }, request: null });
  });
  it("needs to know if the goods come back, and names the reason when nobody explains it", () => {
    expect(check({ reasonCode: "06" }).errors).toEqual({ returnsGoods: "Dinos si vuelven." });
    expect(check({ reasonCode: "06", returnsGoods: "yes" }).request).toEqual({
      reasonCode: "06",
      reason: "Devolución total",
      returnsGoods: true,
    });
  });
  it("does not ask it of what has no stock, nor sends an answer given before", () => {
    const service = { reasonCode: "07", quantities: { 2: "1" }, returnsGoods: "yes", reason: " Mal corte " } as const;
    expect(check(service)).toEqual({
      errors: {},
      request: { reasonCode: "07", reason: "Mal corte", returnsGoods: false, lines: [{ position: 2, quantity: "1" }] },
    });
  });
  it("never takes more than what is left", () => {
    const more = check({ reasonCode: "07", returnsGoods: "no", quantities: { 1: "3.5", 2: "x", 3: "0" } });
    expect(more).toEqual({ errors: { "line-1": "Quedan 3.", "line-2": "Escribe la cantidad." }, request: null });
    const discount = check({ reasonCode: "09", amounts: { 1: "10.01", 2: "1,5" }, quantities: { 3: "1" } });
    expect(discount.errors["line-1"]).toMatch(/^Quedan S\/.10\.00\.$/);
    expect(discount.errors["line-2"]).toBe("Escribe el importe, como 12.50.");
    expect(discount.errors["line-3"]).toBeUndefined();
    expect(check({ reasonCode: "07" }).errors).toEqual({ lines: "Escribe cuánto te devuelven." });
  });
  it("sends amounts for a discount", () => {
    expect(check({ reasonCode: "05", amounts: { 2: "1,0.5" } }).request).toBeNull();
    expect(check({ reasonCode: "05", amounts: { 2: "10.5" } }).request).toEqual({
      reasonCode: "05",
      reason: "Descuento por ítem",
      returnsGoods: false,
      lines: [{ position: 2, amount: "10.50" }],
    });
  });
});

describe("creditNoteEffect", () => {
  it("adds up the stock of the same product and takes the debt down", () => {
    const all = effect({ reasonCode: "06", returnsGoods: "yes" });
    expect(all).toMatchObject({ total: "80.00", owed: "80.00", owes: "0.00", toReturn: "0.00" });
    expect(all.stock).toMatchObject([
      { description: "Clavo", warehouseId: WAREHOUSE, added: "5.0000", before: "-3.0000", after: "2.0000" },
    ]);
    expect(effect({ reasonCode: "06", returnsGoods: "no" })).toMatchObject({ stock: [], undecided: false });
    expect(effect({ reasonCode: "06" })).toMatchObject({ stock: [], undecided: true });
  });
  it("splits a line as the API does", () => {
    expect(effect({ reasonCode: "07", quantities: { 1: "1" } }).total).toBe("3.33");
    expect(effect({ reasonCode: "07", quantities: { 1: "3" } }).total).toBe("10.00");
  });
  it("what was already paid is given back, and other notes on their way come first", () => {
    const some = { reasonCode: "07", quantities: { 2: "1" } } as const;
    expect(effect(some, "20.00")).toMatchObject({ owed: "20.00", owes: "0.00", toReturn: "30.00" });
    expect(effect(some, "80.00", "60.00")).toMatchObject({ owed: "20.00", owes: "0.00", toReturn: "30.00" });
    expect(effect(some, "0.00", "10.00")).toMatchObject({ owed: "0.00", owes: "0.00", toReturn: "50.00" });
    expect(effect(some, "0.00", "0.00", true).toReturn).toBe("0.00");
  });
});
