import { expect, it } from "vitest";
import { explainIssues } from "./sunat-errors";

const issue = (code: string) => ({ code, message: "x" });

it("explains the common ones, with where to fix them", () => {
  expect(explainIssues([issue("2801")])).toMatchObject({ where: "customer", problem: expect.stringContaining("DNI") });
  expect(explainIssues([issue("2800")])).toMatchObject({ where: "customer" });
  expect(explainIssues([issue("3105")])).toMatchObject({ where: "products" });
});
it("takes the first it knows, and never makes one up", () => {
  expect(explainIssues([issue("9999"), issue("2108")])?.problem).toContain("plazo");
  expect(explainIssues([issue("9999"), issue("NO_ANSWER"), issue("constructor")])).toBeNull();
  expect(explainIssues([])).toBeNull();
});
