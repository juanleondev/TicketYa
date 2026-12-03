import { buildSearchText } from "@ticketya/search";
import { api } from "./api";
import { localDb } from "./local-db";

/** Pulls catalog changes since the stored cursor into the local Dexie cache. */
export async function pullCatalog(): Promise<number> {
  let cursor = Number((await localDb.meta.get("catalogCursor"))?.value ?? 0);
  let pulled = 0;
  for (;;) {
    const response = await api.api.v1.sync.pull.$get({ query: { cursor: String(cursor) } });
    if (!response.ok) throw new Error(`Catalog pull failed with ${response.status}`);
    const page = await response.json();

    await localDb.transaction("rw", localDb.products, localDb.meta, async () => {
      await localDb.products.bulkPut(page.products.map((p) => ({ ...p, searchText: buildSearchText(p) })));
      await localDb.meta.put({ key: "catalogCursor", value: page.cursor });
    });
    pulled += page.products.length;
    cursor = page.cursor;
    if (!page.hasMore) return pulled;
  }
}
