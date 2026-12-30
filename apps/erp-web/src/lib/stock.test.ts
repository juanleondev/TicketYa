import { expect, test } from "vitest";
import {
  describeReason,
  describeSource,
  formatChange,
  formatQuantity,
  formatUnitCost,
  isNegative,
  namePlaces,
  placeColumns,
  quantitiesByPlace,
  wasLate,
} from "./stock";

const branches = [
  { id: "b1", name: "Centro", active: true },
  { id: "b2", name: "Norte", active: false },
];
const warehouses = [
  { id: "w2", branchId: "b2", name: "Principal", active: true },
  { id: "w1", branchId: "b1", name: "Principal", active: true },
  { id: "w3", branchId: "b1", name: "Patio", active: false },
];

test("quantities lose the zeros that say nothing, and nothing else", () => {
  expect(formatQuantity("1200.5000")).toBe("1,200.5");
  expect(formatQuantity("0.0000")).toBe("0");
  expect(formatQuantity("-3.1250")).toBe("-3.125");
  expect(formatQuantity("12345678901234.1234")).toBe("12,345,678,901,234.1234");
  expect([isNegative("-0.0001"), isNegative("0.0000"), isNegative("4.0000")]).toEqual([true, false, false]);
});

test("a place says its branch only among several, and whether it is closed", () => {
  expect(namePlaces(branches, warehouses).map(({ id, name }) => [id, name])).toEqual([
    ["w1", "Centro, Principal"],
    ["w3", "Centro, Patio (cerrado)"],
    ["w2", "Norte, Principal (cerrado)"],
  ]);
  expect(namePlaces(branches, warehouses, "b1").map(({ name }) => name)).toEqual(["Principal", "Patio (cerrado)"]);
});

test("each place gets its quantity, in the same order", () => {
  const places = namePlaces(branches, warehouses);
  const row = {
    warehouses: [
      { warehouseId: "w2", branchId: "b2", quantity: "-1.0000" },
      { warehouseId: "w1", branchId: "b1", quantity: "5.0000" },
    ],
  };
  expect(quantitiesByPlace(row, places).map(({ id, quantity }) => [id, quantity])).toEqual([
    ["w1", "5.0000"],
    ["w2", "-1.0000"],
  ]);
  expect(placeColumns(places).map(({ excel }) => excel?.(row as never))).toEqual([
    { type: "decimal", value: "5.0000" },
    undefined,
    { type: "decimal", value: "-1.0000" },
  ]);
});

test("a movement says why, with which document and how much", () => {
  expect(describeReason({ reason: "sale", reversesId: null })).toBe("Venta");
  expect(describeReason({ reason: "sale", reversesId: "x" })).toBe("Anulación: venta");
  const boleta = { type: "boleta", series: "B001", number: "12" };
  expect(describeSource({ type: "sales_document", document: boleta })).toBe("Boleta B001-12");
  expect(describeSource({ type: "transfer", document: { type: "transfer", series: null, number: "7" } })).toBe(
    "Traslado 7",
  );
  expect(describeSource({ type: "adjustment", document: null })).toBe("Ajuste");
  expect([formatChange("10.0000"), formatChange("-2.5000")]).toEqual(["+10", "-2.5"]);
  expect(formatUnitCost("2.5000000")).toMatch(/^S\/\s2\.50$/);
  expect(formatUnitCost("0.0123456")).toMatch(/0\.0123456$/);
  const at = (occurredAt: string) => wasLate({ occurredAt, createdAt: "2026-12-30T12:00:00.500Z" });
  expect([at("2026-12-30T12:00:00.000Z"), at("2026-12-29T12:00:00.000Z")]).toEqual([false, true]);
});
