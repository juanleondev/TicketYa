import { describe, expect, it } from "vitest";
import { mapRow } from "./map-row";

describe("mapRow", () => {
  it("converts decimal soles to céntimos and trims text", () => {
    const product = mapRow({
      externalId: 42,
      sku: " ABC-1 ",
      barcode: "",
      name: " Tubo PVC 1/2 ",
      price: 10.5,
      active: 1,
      sourceUpdatedAt: new Date("2026-12-01T15:00:00Z"),
    });
    expect(product).toMatchObject({
      externalId: "42",
      sku: "ABC-1",
      barcode: null,
      name: "Tubo PVC 1/2",
      price: 1050,
      active: true,
      sourceUpdatedAt: "2026-12-01T15:00:00.000Z",
    });
  });

  it("rejects rows without a name", () => {
    expect(() => mapRow({ externalId: "1", name: "  ", price: 1 })).toThrow();
  });
});
