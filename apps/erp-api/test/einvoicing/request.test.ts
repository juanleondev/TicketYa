import { describe, expect, it } from "vitest";
import { InvalidRequestError, parseRequest } from "../../src/einvoicing/provider";
import {
  type IssueRequestInput,
  issueRequestSchema,
  type VoidRequestInput,
  voidRequestSchema,
} from "../../src/einvoicing/request";
import { boleta, creditNote, drill, factura, fullFactura, person, voidBoletas, voidFacturas } from "./samples";

/** Paths that the check complains about. */
function wrongIn(request: IssueRequestInput): string[] {
  try {
    parseRequest(issueRequestSchema, request);
    return [];
  } catch (error) {
    if (!(error instanceof InvalidRequestError)) throw error;
    return error.issues.map(({ path }) => path);
  }
}
const totals = factura().totals;

describe("documents", () => {
  it.each([factura(), boleta(), creditNote(), fullFactura()])("accepts a correct $type", (request) => {
    expect(wrongIn(request)).toEqual([]);
  });

  it.each<[string, IssueRequestInput, string[]]>([
    ["a total that is not the sum", factura({ totals: { ...totals, total: "118.01" } }), ["totals.total"]],
    ["an IGV that is not the sum", factura({ totals: { ...totals, igv: "18.01", total: "118.01" } }), ["totals.igv"]],
    [
      "a base under the wrong treatment",
      boleta({ totals: { ...totals, exempt: "1.00" } }),
      ["totals.exempt", "totals.total"],
    ],
    [
      "a value that is not price by quantity",
      factura({ lines: [{ ...drill, quantity: "3" }] }),
      ["lines.0.value", "lines.0.unitPrice"],
    ],
    ["another IGV percentage", factura({ igvPercentage: "10" }), ["totals.igv", "lines.0.igv"]],
    ["amounts with more decimals", factura({ totals: { ...totals, total: "118.001" } }), ["totals.total"]],
    ["what is not a number", factura({ lines: [{ ...drill, quantity: "dos" }] }), ["lines.0.quantity"]],
    ["a negative amount", factura({ totals: { ...totals, free: "-1.00" } }), ["totals.free"]],
    ["no lines", factura({ lines: [] }), ["lines", "totals.taxed", "totals.igv"]],
    ["a factura for a person", factura({ customer: person }), ["customer"]],
    ["a factura without customer", factura({ customer: null }), ["customer"]],
    ["the series of a boleta", factura({ series: "B001" }), ["series"]],
    ["a boleta in dollars without customer", boleta({ currency: "USD" }), ["customer"]],
    ["a credit note with another letter", creditNote({ series: "BC01" }), ["series"]],
    ["a wrong RUC", factura({ customer: { ...person, idType: "ruc" } }), ["customer.idNumber"]],
    ["a wrong product code", factura({ lines: [{ ...drill, sunatCode: "123" }] }), ["lines.0.sunatCode"]],
    ["a day that does not exist", factura({ issueDate: "2026-02-30" }), ["issueDate"]],
    [
      "instalments above the total",
      factura({ payment: { kind: "credit", instalments: [{ amount: "118.01", dueDate: "2027-01-30" }] } }),
      ["payment.instalments"],
    ],
    [
      "an instalment due on the issue date",
      factura({ payment: { kind: "credit", instalments: [{ amount: "118.00", dueDate: "2026-12-30" }] } }),
      ["payment.instalments.0.dueDate"],
    ],
  ])("refuses %s", (_, request, paths) => {
    expect(wrongIn(request)).toEqual(paths);
  });

  it("asks who the customer is only above S/ 700.00", () => {
    const of = (value: string, igv: string, total: string) =>
      boleta({
        lines: [{ ...drill, quantity: "1", unitValue: value, unitPrice: total, value, igv }],
        totals: { ...totals, taxed: value, igv, total },
      });
    expect(wrongIn(of("593.22", "106.78", "700.00"))).toEqual([]);
    expect(wrongIn(of("593.23", "106.78", "700.01"))).toEqual(["customer"]);
    expect(wrongIn({ ...of("593.23", "106.78", "700.01"), customer: person })).toEqual([]);
  });

  it("accepts register prices from which the IGV was taken out", () => {
    // S/ 9.99 a unit with IGV, at several quantities, as D2 will derive them.
    for (const quantity of [1, 3, 7, 12, 999]) {
      const cents = 999 * quantity;
      const value = Math.round(cents / 1.18);
      const money = (n: number) => (n / 100).toFixed(2);
      const [taxed, igv, total] = [money(value), money(cents - value), money(cents)];
      const line = {
        ...drill,
        quantity: String(quantity),
        unitValue: "8.4661017",
        unitPrice: "9.99",
        value: taxed,
        igv,
      };
      expect(wrongIn(boleta({ customer: person, lines: [line], totals: { ...totals, taxed, igv, total } }))).toEqual(
        [],
      );
    }
  });

  it("cleans texts that XML cannot carry", () => {
    const { lines } = parseRequest(
      issueRequestSchema,
      factura({ lines: [{ ...drill, description: "  Cable\u0000\n de\t10 m\ud800 " }] }),
    );
    expect(lines[0]?.description).toBe("Cable de 10 m\ufffd");
  });
});

describe("voids", () => {
  const isValid = (request: VoidRequestInput) => voidRequestSchema.safeParse(request).success;

  it("accepts facturas and boletas", () => {
    expect([voidFacturas(), voidBoletas()].map(isValid)).toEqual([true, true]);
  });

  it("refuses repeated documents, another kind and a notice before its documents", () => {
    const request = voidFacturas();
    if (request.type !== "factura") throw new Error("Wrong sample");
    const item = { series: "F001", number: 1, reason: "Error" };
    expect(isValid({ ...request, documents: [item, item] })).toBe(false);
    expect(isValid({ ...request, documents: [{ ...item, series: "B001" }] })).toBe(false);
    expect(isValid({ ...request, noticeDate: "2026-12-28" })).toBe(false);
    expect(isValid({ ...request, documents: [] })).toBe(false);
  });
});
