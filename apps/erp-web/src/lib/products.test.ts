import { expect, test } from "vitest";
import { InputError } from "./api";
import { changesFrom } from "./forms";
import { costWarning, formatCost, formatPrice, parsePrice, readValues, toValues } from "./products";

const plain = (text: string | null) => text?.replace(/\u00a0/g, " ");

test("reads prices as people type them", () => {
  expect(["4.5", " 4,50 ", "0012", "999999999.99", ""].map(parsePrice)).toEqual([
    "4.50",
    "4.50",
    "12.00",
    "999999999.99",
    null,
  ]);
  // "1,250" could be 1250 or 1.25: never guess.
  for (const typed of ["1,250", "1,250.00", "4.555", "-1", "1e3", "S/ 5", "0", "0.00", "."]) {
    expect(() => parsePrice(typed), typed).toThrow(InputError);
  }
});

test("shows prices and costs", () => {
  expect(plain(formatPrice("1250.50"))).toBe("S/ 1,250.50");
  expect(formatPrice(null)).toBe("Por acordar");
  expect(plain(formatCost("12.5000000", "PEN"))).toBe("S/ 12.50");
  expect(plain(formatCost("0.0123456", "PEN"))).toBe("S/ 0.0123456");
});

test("warns when a price does not cover the cost with its IGV", () => {
  const product = { igvType: "taxed", listPrice: "11.80", minPrice: null, lastCostPen: "10.0000000" } as const;
  expect(costWarning(product, "18.00")).toBeNull();
  expect(plain(costWarning({ ...product, listPrice: "11.79" }, "18.00"))).toBe(
    "El precio de lista no cubre el último costo, S/ 10.00 más IGV (18%).",
  );
  // Exactly, not as floats: 11.80 does not cover 10.0000001 with IGV.
  expect(costWarning({ ...product, lastCostPen: "10.0000001" }, "18.00")).not.toBeNull();
  expect(costWarning({ ...product, minPrice: "11.00" }, "18.00")).toContain("El precio mínimo");
  expect(costWarning({ ...product, listPrice: null }, "18.00")).toBeNull();
  expect(costWarning({ ...product, listPrice: "11.04" }, "10.50")).toContain("(10.5%)");
});

test("without IGV the cost is compared as it is", () => {
  const product = { igvType: "exempt", listPrice: "10.00", minPrice: null, lastCostPen: "10.0000000" } as const;
  expect(costWarning(product)).toBeNull();
  expect(plain(costWarning({ ...product, listPrice: "9.99" }))).toBe(
    "El precio de lista no cubre el último costo, S/ 10.00.",
  );
});

test("does not warn about what it cannot know", () => {
  const product = { igvType: "taxed", listPrice: "1.00", minPrice: null } as const;
  expect(costWarning({ ...product, lastCostPen: undefined }, "18.00")).toBeNull();
  expect(costWarning({ ...product, lastCostPen: null }, "18.00")).toBeNull();
  expect(costWarning({ ...product, lastCostPen: "10.0000000" })).toBeNull();
});

test("a form that was not touched changes nothing", () => {
  const values = toValues({
    id: "p",
    code: "000001",
    sku: "A-1",
    previousCode: null,
    barcode: null,
    name: "Tubo",
    family: { id: "f", name: "Tuberías" },
    group: null,
    brand: null,
    unit: { id: "u", name: "Unidad", sunatCode: "NIU" },
    igvType: "taxed",
    listPrice: "4.50",
    minPrice: null,
    supplier: { id: "s", name: "Importadora" },
    sunatCode: null,
    active: true,
    deletedAt: null,
  });
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) if (name !== "supplierId") data.set(name, value ?? "");
  expect(changesFrom(values, readValues(data, "s"))).toBeNull();
  data.set("listPrice", "4,5");
  data.set("sku", " ");
  expect(changesFrom(values, readValues(data, null))).toEqual({ sku: null, supplierId: null });
});
