import { expect, test } from "vitest";
import { addEntry, type CountEntry, clockOffset, countRequest, MAX_ENTRIES } from "./stock-counts";

const product = (id: string) => ({ id, code: id, name: id, unit: "Unidad" });
const AT = "2026-12-30T10:00:00.000Z";
const LATER = "2026-12-30T10:00:05.000Z";

test("each reading is one more, and one chosen by name waits for its quantity", () => {
  let entries = addEntry([], product("a"), true, AT);
  entries = addEntry(entries, product("b"), false, AT);
  entries = addEntry(entries, product("a"), true, LATER);
  expect(entries.map(({ product, quantity, countedAt }) => [product.id, quantity, countedAt])).toEqual([
    ["b", "", AT],
    ["a", "2", LATER],
  ]);
  // Choosing it again only goes back to it.
  expect(addEntry(entries, product("a"), false, "x")).toEqual(entries);
  const wrong: CountEntry[] = [{ product: product("a"), quantity: "2,5", countedAt: AT }];
  expect(addEntry(wrong, product("a"), true, LATER)).toEqual(wrong);
});

test("takes no more than the API does", () => {
  const full = Array.from({ length: MAX_ENTRIES }, (_, i) => ({
    product: product(`${i}`),
    quantity: "1",
    countedAt: AT,
  }));
  expect(addEntry(full, product("new"), true, AT)).toHaveLength(MAX_ENTRIES);
  expect(addEntry(full, product("3"), true, AT)[3]?.quantity).toBe("2");
});

test("zero is a count, and nothing written is not", () => {
  const entry = (quantity: string, countedAt: string | null = AT) => ({ product: product("a"), quantity, countedAt });
  expect(countRequest([entry("0")])).toEqual({ lines: [{ productId: "a", quantity: "0", countedAt: AT }] });
  expect(countRequest([entry("1,200.5", null)])).toEqual({ lines: [{ productId: "a", quantity: "1200.5" }] });
  for (const wrong of ["", "-1", "3,5", "12345678901"]) expect(countRequest([entry(wrong)])).toBeNull();
  expect(countRequest([])).toBeNull();
});

test("the clock of the computer may be wrong", () => {
  const now = Date.parse("2026-12-30T09:00:00.000Z");
  expect(clockOffset("Wed, 30 Dec 2026 10:00:00 GMT", now)).toBe(3_601_000);
  expect(clockOffset(null, now)).toBeNull();
  expect(clockOffset("nothing", now)).toBeNull();
});
