import type { Product } from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import { appendSemanticHits, looksLikeBarcode, ProductSearchIndex } from "./search";

let version = 0;
function product(id: string, fields: Partial<Product> & { name: string }): Product {
  return {
    id,
    externalId: id,
    sku: null,
    barcode: null,
    alias: null,
    brand: null,
    category: null,
    unit: "unit",
    price: 1000,
    priceUsd: null,
    active: true,
    deleted: false,
    version: ++version,
    ...fields,
  };
}

const catalog: Product[] = [
  product("p1", {
    name: "PVC pipe 1/2 in",
    brand: "Pavco",
    category: "Plumbing",
    sku: "PLB-001",
    barcode: "7750000000017",
  }),
  product("p2", { name: "PVC pipe 3/4 in", brand: "Pavco", category: "Plumbing", sku: "PLB-002" }),
  product("p3", { name: "Chrome faucet", brand: "Vainsa", category: "Plumbing", sku: "PLB-010" }),
  product("p4", { name: "Brass faucet", brand: "Vainsa", category: "Plumbing", sku: "PLB-011" }),
  product("p5", { name: "Claw hammer 16 oz", brand: "Stanley", category: "Tools", sku: "TLS-100" }),
  product("p6", { name: "Rubber mallet", brand: "Truper", category: "Tools", sku: "TLS-101", active: false }),
  product("p7", { name: "Hammer drill", brand: "Bosch", category: "Power tools", deleted: true }),
  // A SKU that looks like another product's barcode: the barcode wins.
  product("p8", { name: "Wood screw box", sku: "7750000000017" }),
];

const index = new ProductSearchIndex(catalog);
const ids = (query: string, synonyms: string[][] = []) => index.search(query, synonyms).map((hit) => hit.product.id);

describe("ProductSearchIndex", () => {
  it("indexes only active, non-deleted products", () => {
    expect(index.size).toBe(6);
    expect(index.get("p6")).toBeUndefined();
    expect(ids("mallet")).toEqual([]);
    expect(ids("hammer")).toEqual(["p5"]);
  });

  it("puts an exact barcode match first and marks it", () => {
    const hits = index.search("7750000000017");
    expect(hits[0]).toMatchObject({ product: { id: "p1" }, match: "exact" });
    expect(hits.filter((hit) => hit.product.id === "p1")).toHaveLength(1);
  });

  it("matches SKUs exactly regardless of case and punctuation", () => {
    expect(index.findExact("plb-010")?.id).toBe("p3");
    expect(index.findExact(" PLB010 ")?.id).toBe("p3");
    expect(index.search("plb-010")[0]).toMatchObject({ product: { id: "p3" }, match: "exact" });
    expect(index.findExact("PLB")).toBeUndefined();
  });

  it("matches word prefixes and tolerates typos", () => {
    expect(ids("fauc")).toEqual(expect.arrayContaining(["p3", "p4"]));
    expect(ids("hamer")).toContain("p5");
  });

  it("requires every query token (AND across tokens)", () => {
    expect(ids("chrome faucet")).toEqual(["p3"]);
    expect(ids("pavco 3/4")).toEqual(["p2"]);
  });

  it("normalizes fractions the same way as the catalog", () => {
    expect(ids("pipe 1/2")).toEqual(["p1"]);
  });

  it("expands synonyms as alternatives within a token", () => {
    const synonyms = [["tap", "faucet", "grifo"]];
    expect(ids("tap", synonyms)).toEqual(expect.arrayContaining(["p3", "p4"]));
    expect(ids("grifo chrome", synonyms)).toEqual(["p3"]);
    expect(ids("tap")).toEqual([]);
  });

  it("returns nothing for a blank query and respects the limit", () => {
    expect(ids("   ")).toEqual([]);
    expect(index.search("plumbing", [], 2)).toHaveLength(2);
  });
});

describe("appendSemanticHits", () => {
  it("appends unseen sellable products after local hits", () => {
    const local = index.search("chrome");
    const merged = appendSemanticHits(local, ["p3", "p4", "p6", "missing", "p5"], index);
    expect(merged.map((hit) => [hit.product.id, hit.match])).toEqual([
      ["p3", "text"],
      ["p4", "semantic"],
      ["p5", "semantic"],
    ]);
  });

  it("caps the number of suggestions", () => {
    expect(appendSemanticHits([], ["p1", "p2", "p3"], index, 2)).toHaveLength(2);
  });
});

describe("looksLikeBarcode", () => {
  it("detects scanner input", () => {
    expect(looksLikeBarcode("7750000000017")).toBe(true);
    expect(looksLikeBarcode("PLB-001")).toBe(false);
    expect(looksLikeBarcode("123")).toBe(false);
  });
});
