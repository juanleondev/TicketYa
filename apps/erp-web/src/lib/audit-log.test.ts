import { expect, test } from "vitest";
import { describeAction, describeChanges } from "./audit-log";

test("names actions, and shows unknown ones as they come", () => {
  expect(describeAction("company.updated", "company")).toBe("Cambió · Empresa");
  expect(describeAction("stock.adjusted", "stock")).toBe("adjusted · stock");
});

test("lists only the fields that changed", () => {
  const row = { id: "1", ruc: "20999999991", legalName: "Demo", updatedAt: "a" };
  expect(describeChanges(row, { ...row, legalName: "Otra", updatedAt: "b" })).toEqual([
    { field: "Razón social", before: "Demo", after: "Otra" },
  ]);
  expect(describeChanges(null, row)).toEqual([
    { field: "RUC", before: "—", after: "20999999991" },
    { field: "Razón social", before: "—", after: "Demo" },
  ]);
  expect(describeChanges({ tags: ["a"], active: true }, { tags: ["b"], active: false })).toEqual([
    { field: "tags", before: '["a"]', after: '["b"]' },
    { field: "active", before: "true", after: "false" },
  ]);
  expect(describeChanges(null, null)).toEqual([]);
});
