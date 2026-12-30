import { expect, it } from "vitest";
import { explainRefusal } from "./sunat-errors";

type Refused = Parameters<typeof explainRefusal>[0];
const explain = (codes: string[], more: Partial<Refused> = {}) =>
  explainRefusal({
    type: "factura",
    status: "rejected",
    customerId: "c",
    issues: codes.map((code) => ({ code, message: "x" })),
    ...more,
  });

it("explains the common ones, with where to fix them", () => {
  expect(explain(["2801"])).toMatchObject({ where: "new_customer", problem: expect.stringContaining("DNI") });
  expect(explain(["2800"])).toMatchObject({ where: "new_customer" });
  expect(explain(["2022"])).toMatchObject({ where: "customer" });
  expect(explain(["3105"])?.fix).toContain("error nuestro");
});
it("takes the first it knows, and never makes one up", () => {
  expect(explain(["9999", "2108"])?.problem).toContain("plazo");
  expect(explain(["9999", "NO_ANSWER", "constructor"])).toBeNull();
  expect(explain([])).toBeNull();
});
it("says nothing of a customer when there is none, nor of a RUC in a boleta", () => {
  expect(explain(["2800"], { type: "boleta", customerId: null })).toBeNull();
  expect(explain(["2108"], { type: "boleta", customerId: null })?.problem).toContain("plazo");
  expect(explain(["2017"], { type: "boleta" })?.problem).not.toContain("factura");
});
it("does not ask to register again the customer of a credit note", () => {
  expect(explain(["2017"], { type: "factura_credit_note" })).toBeNull();
  expect(explain(["2022"], { type: "boleta_credit_note" })).toBeNull();
  expect(explain(["2108"], { type: "factura_credit_note" })?.problem).toContain("plazo");
});
it("does not explain with the answer about the document of someone else", () => {
  expect(explain(["2017"], { status: "conflict" })).toBeNull();
  expect(explain(["2017"], { status: "pending" })).toBeNull();
});
