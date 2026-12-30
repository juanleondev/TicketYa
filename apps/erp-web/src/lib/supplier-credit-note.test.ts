import type { Purchase } from "@ticketya/erp-api/schemas/purchases";
import { describe, expect, it } from "vitest";
import { checkNote, EMPTY_NOTE, type NoteValues, noteTotals, remainingOf, returnable } from "./supplier-credit-note";

const line = (id: string, change: Partial<Purchase["lines"][number]> = {}) =>
  ({ id, quantity: "10.0000", returned: "0.0000", unitCost: "2.0000000", igvType: "taxed", ...change }) as never;
const A = "0190a000-0000-7000-8000-000000000001";
const B = "0190a000-0000-7000-8000-000000000002";
const purchase = (change: Partial<Purchase> = {}) =>
  ({
    status: "registered",
    documentType: "factura",
    issueDate: "2026-12-01",
    receivedDate: "2026-12-03",
    base: "40.00",
    taxableBase: "40.00",
    igv: "7.20",
    lines: [line(A), line(B, { returned: "4.5000" })],
    ...change,
  }) as Purchase;
const note = (change: Partial<NoteValues> = {}): NoteValues => ({
  ...EMPTY_NOTE,
  series: "f001",
  number: "0009",
  issueDate: "2026-12-05",
  quantities: { [A]: "5" },
  ...change,
});
const errorsOf = (values: NoteValues, of = purchase()) => checkNote(of, values, "2026-12-10").errors;

describe("supplier credit note", () => {
  it("knows what is left to return", () => {
    const { lines } = purchase({ lines: [line(A, { returned: "10.0000" }), line(B, { returned: "4.5000" })] });
    expect(lines.map(remainingOf)).toEqual(["0", "5.5"]);
    expect(returnable(purchase({ lines })).map(({ id }) => id)).toEqual([B]);
    expect(returnable(purchase({ status: "void" }))).toEqual([]);
  });

  it("calculates its amounts, or takes the printed ones", () => {
    expect(noteTotals(purchase(), note())).toMatchObject({
      calculated: { base: "10.00", igv: "1.80" },
      total: "11.80",
    });
    expect(noteTotals(purchase(), note({ igv: "1.82" })).total).toBe("11.82");
    expect(noteTotals(purchase(), note({ quantities: { [A]: "x" } })).total).toBe("0.00");
  });

  it("sends only the lines with a quantity", () => {
    const { request, errors } = checkNote(purchase(), note({ quantities: { [A]: "5", [B]: "0" } }), "2026-12-10");
    expect(errors).toEqual({});
    expect(request).toMatchObject({ series: "F001", number: "9", lines: [{ purchaseLineId: A, quantity: "5" }] });
  });

  it("says everything that is wrong at once", () => {
    expect(errorsOf(EMPTY_NOTE)).toEqual({
      series: "Escribe la serie, como F001.",
      number: "Escribe el número.",
      issueDate: "Escribe la fecha como dd/mm/aaaa.",
      lines: "Escribe cuánto devuelves de un producto.",
    });
    expect(errorsOf(note({ quantities: { [A]: "x", [B]: "6" } }))).toEqual({
      [`${A}.quantity`]: "Escribe la cantidad.",
      [`${B}.quantity`]: "Quedan 5.5.",
    });
    expect(errorsOf(note({ issueDate: "2026-11-30", returnedDate: "2026-12-02" }))).toEqual({
      issueDate: "No puede ser anterior a la compra.",
      returnedDate: "No puede ser anterior al ingreso.",
    });
    expect(errorsOf(note({ issueDate: "2026-12-11" }))).toEqual({ issueDate: "No puede ser futura." });
    expect(errorsOf(note({ igv: "1.90" }))).toEqual({
      igv: "No coincide con el calculado, 1.80. Revisa las cantidades.",
    });
    expect(errorsOf(note({ series: "" }), purchase({ documentType: "other" }))).toEqual({});
  });
});
