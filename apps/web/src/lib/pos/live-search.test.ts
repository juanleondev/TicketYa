import type { LiveProduct } from "@ticketya/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askSource, checkResult, findByCode, liveHits, SOURCE_REST_MS, SourceHealth } from "./live-search";

const item = (id: string, over: Partial<LiveProduct> = {}): LiveProduct => ({
  id,
  externalId: id,
  sku: `ROD-${id}`,
  barcode: null,
  alias: `PR-${id}`,
  name: `Product ${id}`,
  brand: null,
  category: null,
  unit: null,
  price: 1000,
  priceUsd: null,
  stock: 2,
  ...over,
});

describe("askSource", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("returns the products of the source, also when there are none", async () => {
    expect(await askSource(async () => ({ available: true, products: [item("1")] }), 1500)).toMatchObject({
      products: [{ id: "1" }],
      skipped: 0,
    });
    expect(await askSource(async () => ({ available: true, products: [], skipped: 6 }), 1500)).toEqual({
      products: [],
      skipped: 6,
    });
  });

  it("gives up when the source is unavailable, fails or takes too long", async () => {
    expect(await askSource(async () => ({ available: false, products: [] }), 1500)).toBeNull();
    expect(await askSource(() => Promise.reject(new TypeError("offline")), 1500)).toBeNull();

    let signal: AbortSignal | undefined;
    const slow = askSource((s) => {
      signal = s;
      return new Promise(() => {});
    }, 1500);
    let settled = false;
    void slow.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(1499);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await slow).toBeNull();
    expect(signal?.aborted).toBe(true);
  });

  it("rejects when the search was replaced by another one", async () => {
    const outer = new AbortController();
    const pending = askSource(
      (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
      1500,
      outer.signal,
    );
    outer.abort();
    await expect(pending).rejects.toThrow();
  });
});

describe("SourceHealth", () => {
  it("rests after a failure and recovers with an answer or with time", () => {
    const health = new SourceHealth();
    expect(health.isDown(0)).toBe(false);
    health.report(false, 1000);
    expect(health.isDown(1000 + SOURCE_REST_MS - 1)).toBe(true);
    expect(health.isDown(1000 + SOURCE_REST_MS)).toBe(false);
    health.report(false, 1000);
    health.report(true, 2000);
    expect(health.isDown(2000)).toBe(false);
  });
});

describe("live results", () => {
  it("puts the exact code first and keeps the order of the source", () => {
    const hits = liveHits([item("1"), item("2"), item("3")], "pr 3");
    expect(hits.map((hit) => [hit.product.id, hit.match])).toEqual([
      ["3", "exact"],
      ["1", "text"],
      ["2", "text"],
    ]);
    expect(hits[0]?.live).toEqual({ stock: 2 });
  });

  it("prefers a barcode over another product's SKU", () => {
    const products = [item("1", { sku: "775" }), item("2", { barcode: "775" })];
    expect(findByCode(products, "775")?.id).toBe("2");
    expect(findByCode(products, " ")).toBeUndefined();
  });
});

describe("checkResult", () => {
  it("keeps the other branches apart from the product that goes to the cart", () => {
    const otherBranches = [{ name: "Norte", stock: 4 }];
    const check = checkResult({ products: [item("1", { stock: null, otherBranches })], skipped: 0 }, "1");
    expect(check).toMatchObject({ status: "confirmed", stock: null, otherBranches });
    expect(check.status === "confirmed" && "otherBranches" in check.product).toBe(false);
  });

  it("confirms price and stock, or says why it could not", () => {
    expect(checkResult({ products: [item("1", { price: 1200, stock: 0 })], skipped: 0 }, "1")).toMatchObject({
      status: "confirmed",
      product: { id: "1", price: 1200 },
      stock: 0,
    });
    expect(checkResult({ products: [item("2")], skipped: 0 }, "1")).toEqual({ status: "missing" });
    expect(checkResult({ products: [], skipped: 1 }, "1")).toEqual({ status: "unpriced" });
    expect(checkResult(null, "1")).toEqual({ status: "failed" });
  });
});
