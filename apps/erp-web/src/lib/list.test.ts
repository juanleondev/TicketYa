import { expect, test } from "vitest";
import { fetchAllRows, type ListQuery } from "./list";

/** Newest first, like our lists. `change` runs before each page after the first. */
function source(ids: number[], change: (ids: number[]) => void = () => {}) {
  return async ({ page, pageSize }: ListQuery) => {
    if (page !== "1") change(ids);
    const start = (Number(page) - 1) * Number(pageSize);
    return { rows: ids.slice(start, start + Number(pageSize)), total: ids.length };
  };
}
const range = (length: number) => Array.from({ length }, (_, i) => length - i);

test("gets every page", async () => {
  for (const length of [0, 1, 100, 250]) {
    expect(await fetchAllRows(source(range(length)), String, {})).toEqual(range(length));
  }
});

test("does not repeat rows when others are added meanwhile", async () => {
  const added = source(range(250), (ids) => ids.unshift((ids[0] ?? 0) + 1));
  expect(await fetchAllRows(added, String, {})).toEqual(range(250));
});

test("fails rather than leaving rows out", async () => {
  const removed = source(range(250), (ids) => ids.splice(0, 1));
  await expect(fetchAllRows(removed, String, {})).rejects.toThrow("La lista cambió");
});

test("refuses too many rows after the first page", async () => {
  let pages = 0;
  const fetchPage = async () => {
    pages++;
    return { rows: range(100), total: 10_001 };
  };
  await expect(fetchAllRows(fetchPage, String, {})).rejects.toThrow("Usa los filtros");
  expect(pages).toBe(1);
});
