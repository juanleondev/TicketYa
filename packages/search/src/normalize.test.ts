import { describe, expect, it } from "vitest";
import { buildSearchText, normalizeText, tokenize } from "./normalize";
import { expandQuery } from "./synonyms";

describe("normalizeText", () => {
  it("strips accents and lowercases", () => {
    expect(normalizeText("Caño de AGUA Fría")).toBe("cano de agua fria");
  });

  it("unifies fraction and unit spellings", () => {
    expect(normalizeText('Tubo PVC 1/2"')).toBe(normalizeText("tubo pvc media pulgada"));
    expect(normalizeText("Cable 2.5 metros")).toBe("cable 2.5m");
    expect(normalizeText("Cemento 42,5 Kg")).toBe("cemento 42.5kg");
  });
});

describe("tokenize", () => {
  it("returns no tokens for blank input", () => {
    expect(tokenize("   ")).toEqual([]);
  });
});

describe("buildSearchText", () => {
  it("joins the searchable fields and skips empty ones", () => {
    expect(buildSearchText({ name: "Llave Térmica", brand: "Schneider", sku: null, barcode: "775001" })).toBe(
      "llave termica schneider 775001",
    );
  });
});

describe("expandQuery", () => {
  it("expands tokens with their synonym group", () => {
    const expanded = expandQuery("Caño cromado", [["grifo", "caño", "llave"]]);
    expect(expanded[0]).toEqual(expect.arrayContaining(["grifo", "cano", "llave"]));
    expect(expanded[1]).toEqual(["cromado"]);
  });
});
