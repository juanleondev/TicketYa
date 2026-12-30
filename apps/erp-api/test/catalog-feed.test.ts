import { randomUUID } from "node:crypto";
import { catalogChangesV1Schema, catalogLookupV1Schema } from "@ticketya/contracts";
import { schema } from "@ticketya/erp-db";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { DEV_SESSION_HEADER } from "../src/lib/session";
import { createBranch, updateBranch } from "../src/services/branches";
import { listCatalogChanges, lookupCatalog } from "../src/services/catalog-feed";
import { createProduct, deleteProduct, recordLastCosts, updateProduct } from "../src/services/products";
import { moveStock } from "../src/services/stock";
import { createTenant, env, useDb, writeAs } from "./helpers";

const db = useDb();

async function setup() {
  const { tenantId } = await createTenant(db);
  const [unit] = await db.insert(schema.unit).values({ tenantId, name: "Unidad", sunatCode: "NIU" }).returning();
  if (!unit) throw new Error("no unit");
  const add = (name: string, more: object = {}) =>
    writeAs(db, tenantId, (w) =>
      createProduct(w, ["owner"], { name, unitId: unit.id, listPrice: "12.50", ...more } as never),
    );
  const ask = async (cursor: string | null = null, limit = 500) => {
    const page = await listCatalogChanges(db, { tenantId, cursor, limit });
    expect(catalogChangesV1Schema.parse(page)).toEqual(page);
    return page;
  };
  /** Waits for the open transactions of the other test files, which run at the same time. */
  const changes = (cursor?: string | null, limit?: number) =>
    vi.waitFor(
      async () => {
        const page = await ask(cursor, limit);
        if (page.resumeFrom) throw new Error("There are open transactions");
        return page;
      },
      { timeout: 10_000, interval: 20 },
    );
  return { tenantId, unit, add, ask, changes };
}

describe("catalog changes", () => {
  it("sends what a register needs, and never the cost", async () => {
    const { tenantId, add, changes } = await setup();
    const [family] = await db.insert(schema.productFamily).values({ tenantId, name: "Rodamientos" }).returning();
    const [brand] = await db.insert(schema.brand).values({ tenantId, name: "SKF" }).returning();
    const product = await add("Rodamiento 6205", {
      sku: "6205-2RS",
      barcode: "7750000000017",
      listPrice: "1234.05",
      familyId: family?.id,
      brandId: brand?.id,
    });
    await writeAs(db, tenantId, (w) =>
      recordLastCosts(w, new Map([[product.id, { pen: "987.6543210", usd: "263.1" }]])),
    );

    const page = await changes();
    expect(page).toMatchObject({ hasMore: false });
    expect(page.products).toEqual([
      {
        id: product.id,
        sku: "6205-2RS",
        alias: "000001",
        barcode: "7750000000017",
        name: "Rodamiento 6205",
        description: null,
        brand: "SKF",
        category: "Rodamientos",
        unit: "Unidad",
        salePrice: 123_405,
        salePriceUsd: null,
        active: true,
        stock: [],
        updatedAt: expect.any(String),
      },
    ]);
    expect(JSON.stringify(page)).not.toMatch(/987[.]6|98765|263[.]1|26310/);
  });

  it("uses the internal code when there is no other", async () => {
    const { add, changes } = await setup();
    await add("Sin código");
    await add("Con código anterior", { previousCode: "VIEJO-1" });
    expect((await changes()).products.map(({ sku, alias }) => [sku, alias])).toEqual([
      ["000001", null],
      ["000002", "VIEJO-1"],
    ]);
  });

  it("sends only what changed after the cursor, also a renamed brand", async () => {
    const { tenantId, add, changes } = await setup();
    const [brand] = await db.insert(schema.brand).values({ tenantId, name: "SKF" }).returning();
    const branded = await add("Con marca", { brandId: brand?.id });
    const other = await add("Sin marca");
    const first = await changes();
    expect(first.products).toHaveLength(2);
    expect(await changes(first.cursor)).toEqual({ products: [], cursor: first.cursor, hasMore: false });

    await writeAs(db, tenantId, (w) => updateProduct(w, ["owner"], other.id, { listPrice: "9.90" }));
    const second = await changes(first.cursor);
    expect(second.products.map(({ id, salePrice }) => [id, salePrice])).toEqual([[other.id, 990]]);

    await db
      .update(schema.brand)
      .set({ name: "NSK" })
      .where(eq(schema.brand.id, brand?.id ?? ""));
    const third = await changes(second.cursor);
    expect(third.products.map(({ id, brand: name }) => [id, name])).toEqual([[branded.id, "NSK"]]);
  });

  it("does not tell when only the cost, the minimum price or the supplier changed", async () => {
    const { tenantId, add, changes } = await setup();
    const product = await add("Broca");
    const { cursor } = await changes();
    await writeAs(db, tenantId, (w) => recordLastCosts(w, new Map([[product.id, { pen: "3.21", usd: null }]])));
    await writeAs(db, tenantId, (w) => updateProduct(w, ["owner"], product.id, { minPrice: "10.00" }));
    expect((await changes(cursor)).products).toEqual([]);
  });

  it("sends as not for sale what was deactivated, deleted or has no price", async () => {
    const { tenantId, add, changes } = await setup();
    const [inactive, deleted, unpriced] = [await add("A"), await add("B"), await add("C")];
    const { cursor } = await changes();
    await writeAs(db, tenantId, (w) => updateProduct(w, ["owner"], inactive.id, { active: false }));
    await writeAs(db, tenantId, (w) => deleteProduct(w, deleted.id));
    await writeAs(db, tenantId, (w) => updateProduct(w, ["owner"], unpriced.id, { listPrice: null }));
    const page = await changes(cursor);
    expect(page.products.map(({ id, active }) => [id, active])).toEqual([
      [inactive.id, false],
      [deleted.id, false],
      [unpriced.id, false],
    ]);
  });

  it("goes page by page without losing or repeating products of one transaction", async () => {
    const { tenantId, unit, changes } = await setup();
    await db.insert(schema.product).values(
      Array.from({ length: 25 }, (_, i) => ({
        tenantId,
        code: i + 1,
        name: `Producto ${i}`,
        unitId: unit.id,
        listPrice: "1.00",
        searchText: "",
      })),
    );
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let more = true; more; ) {
      const page = await changes(cursor, 10);
      seen.push(...page.products.map((product) => product.id));
      ({ cursor, hasMore: more } = page);
    }
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
  });

  it("never skips a change that commits late", async () => {
    const { tenantId, add, ask, changes } = await setup();
    const [slow, fast] = [await add("Lento"), await add("Rápido")];
    const { cursor } = await changes();

    let commit = () => {};
    const waiting = new Promise<void>((resolve) => {
      commit = resolve;
    });
    let started = () => {};
    const written = new Promise<void>((resolve) => {
      started = resolve;
    });
    const transaction = writeAs(db, tenantId, async (w) => {
      await updateProduct(w, ["owner"], slow.id, { listPrice: "2.00" });
      started();
      await waiting;
    });
    await written;
    await writeAs(db, tenantId, (w) => updateProduct(w, ["owner"], fast.id, { listPrice: "3.00" }));
    const during = await ask(cursor);
    // The one already saved is sent now, and again later: the cursor must not go past the open one.
    expect(during.products.map(({ id }) => id)).toEqual([fast.id]);
    expect(during.resumeFrom).toBe(cursor);

    commit();
    await transaction;
    const after = await changes(during.resumeFrom);
    expect(after.products.map(({ id, salePrice }) => [id, salePrice])).toEqual([
      [slow.id, 200],
      [fast.id, 300],
    ]);
  });

  it("starts again after a restore, where transactions have lower numbers", async () => {
    const { tenantId, add, changes } = await setup();
    const product = await add("Restaurado");
    await db.execute(sql`update product set changed_xid = '9999999999' where id = ${product.id}`);
    for (const cursor of [null, `9999999999:${product.id}`, "0", "otro formato"]) {
      const page = await changes(cursor);
      expect(page.products.map(({ id }) => id)).toEqual([product.id]);
      // It ends: the cursor it gives is one of this server.
      expect((await changes(page.cursor)).products).toEqual([]);
    }
    await writeAs(db, tenantId, (w) => updateProduct(w, ["owner"], product.id, { name: "Otro" }));
    expect((await changes(`0:${product.id}`)).products).toHaveLength(1);
  });

  it("never mixes businesses", async () => {
    const [one, two] = [await setup(), await setup()];
    await one.add("Uno");
    await two.add("Dos");
    expect((await one.changes()).products.map(({ name }) => name)).toEqual(["Uno"]);
  });
});

describe("telling TicketYa", () => {
  async function send(
    tenantId: string,
    method: string,
    path: string,
    body: object,
    catalogChanged: () => Promise<void>,
  ) {
    const tasks: Promise<unknown>[] = [];
    const session = { tenantId, user: { id: "u", name: "Rosa" }, roles: ["owner"], branches: "all" };
    const headers = {
      "Content-Type": "application/json",
      "Idempotency-Key": crypto.randomUUID(),
      Origin: env.ERP_APP_URL,
      [DEV_SESSION_HEADER]: encodeURIComponent(JSON.stringify(session)),
    };
    const ctx = { waitUntil: (task: Promise<unknown>) => tasks.push(task), passThroughOnException() {} };
    const response = await app.request(
      `/api/v1${path}`,
      { method, headers, body: JSON.stringify(body) },
      { ...env, TICKETYA: { ...env.TICKETYA, catalogChanged } },
      ctx as never,
    );
    await Promise.all(tasks);
    return response;
  }

  it("does it after a change of the catalog, and only then", async () => {
    const { tenantId, unit } = await setup();
    const told = vi.fn(async () => {});
    const product = { name: "Broca", unitId: unit.id };
    expect((await send(tenantId, "POST", "/products", product, told)).status).toBe(201);
    expect(told).toHaveBeenCalledExactlyOnceWith("secret", tenantId);
    expect((await send(tenantId, "POST", "/products", { name: "" }, told)).status).toBe(400);
    expect((await send(tenantId, "PATCH", "/company", { legalName: "Otro S.A.C." }, told)).status).toBe(200);
    expect(told).toHaveBeenCalledOnce();
  });

  it("saves the change when TicketYa does not answer", async () => {
    const { tenantId, unit, changes } = await setup();
    const down = async () => {
      throw new Error("down");
    };
    const response = await send(tenantId, "POST", "/products", { name: "Broca", unitId: unit.id }, down);
    expect(response.status).toBe(201);
    expect((await changes()).products).toHaveLength(1);
  });
});

describe("catalog lookup", () => {
  async function withBranches() {
    const { tenantId, add } = await setup();
    const open = (name: string, establishmentCode: string, storeId: string | null = null) =>
      writeAs(db, tenantId, (w) => createBranch(w, { name, establishmentCode, storeId }));
    const [main, north] = [await open("Principal", "0000", "store-1"), await open("Norte", "0001")];
    const place = async (branchId: string) => {
      const [row] = await db.select().from(schema.warehouse).where(eq(schema.warehouse.branchId, branchId));
      return row?.id ?? "";
    };
    const move = (productId: string, warehouseId: string, quantity: string, reason: "purchase" | "sale" = "purchase") =>
      writeAs(db, tenantId, (w) =>
        moveStock(w, { type: "adjustment", id: randomUUID() }, [
          { line: "1", productId, warehouseId, reason, quantity, ...(reason === "purchase" && { unitCost: "987.65" }) },
        ]),
      );
    const lookup = async (...productIds: string[]) => {
      const answer = await lookupCatalog(db, { tenantId, productIds });
      expect(catalogLookupV1Schema.parse(answer)).toEqual(answer);
      return answer.products;
    };
    return { tenantId, add, open, main, north, place, move, lookup };
  }

  it("adds the warehouses of each branch, also without stock, and never sends the cost", async () => {
    const { tenantId, add, main, north, place, move, lookup } = await withBranches();
    const [nail, tube] = [await add("Clavo"), await add("Tubo")];
    const [second] = await db
      .insert(schema.warehouse)
      .values({ tenantId, branchId: main.id, name: "Depósito" })
      .returning();
    await move(nail.id, await place(main.id), "10.1");
    await move(nail.id, second?.id ?? "", "0.2");
    await move(tube.id, await place(north.id), "3", "sale");

    const products = await lookup(nail.id, tube.id);
    const stock = (name: string) =>
      products.find((item) => item.name === name)?.stock.map((row) => [row.branchName, row.storeId, row.quantity]);
    expect(stock("Clavo")).toEqual([
      ["Principal", "store-1", 10.3],
      ["Norte", null, 0],
    ]);
    expect(stock("Tubo")).toEqual([
      ["Principal", "store-1", 0],
      ["Norte", null, -3],
    ]);
    expect(products[0]).toMatchObject({ salePrice: 1250, active: true });
    expect(JSON.stringify(products)).not.toMatch(/987[.]65|98765|cost/i);
  });

  it("does not say 0 for a service, or for what never had stock, nor counts a closed warehouse", async () => {
    const { tenantId, add, main, place, move, lookup } = await withBranches();
    const [service] = await db.insert(schema.unit).values({ tenantId, name: "Servicio", sunatCode: "ZZ" }).returning();
    const [install, fresh, nail] = [
      await add("Instalación", { unitId: service?.id }),
      await add("Nuevo"),
      await add("Clavo"),
    ];
    const [closed] = await db
      .insert(schema.warehouse)
      .values({ tenantId, branchId: main.id, name: "Cerrado" })
      .returning();
    await move(nail.id, await place(main.id), "2");
    await move(nail.id, closed?.id ?? "", "3");
    await db
      .update(schema.warehouse)
      .set({ active: false })
      .where(eq(schema.warehouse.id, closed?.id ?? ""));
    const stock = new Map((await lookup(install.id, fresh.id, nail.id)).map((item) => [item.name, item.stock]));
    expect([stock.get("Instalación"), stock.get("Nuevo")]).toEqual([[], []]);
    expect(stock.get("Clavo")?.map(({ quantity }) => quantity)).toEqual([2, 0]);
  });

  it("leaves out closed branches, and what is not of the business", async () => {
    const { tenantId, add, main, north, place, move, lookup } = await withBranches();
    const other = await withBranches();
    const [nail, foreign] = [await add("Clavo"), await other.add("Ajeno")];
    await writeAs(db, tenantId, (w) => updateBranch(w, north.id, { active: false }));
    await move(nail.id, await place(main.id), "1");
    const products = await lookup(nail.id, foreign.id, randomUUID());
    expect(products.map(({ name }) => name)).toEqual(["Clavo"]);
    expect(products[0]?.stock.map(({ branchName }) => branchName)).toEqual(["Principal"]);
  });

  it("says that a deleted product, or one without a price, is not for sale", async () => {
    const { tenantId, add, lookup } = await withBranches();
    const [gone, unpriced] = [await add("Borrado"), await add("Sin precio", { listPrice: null })];
    await writeAs(db, tenantId, (w) => deleteProduct(w, gone.id));
    expect((await lookup(gone.id, unpriced.id)).map(({ active }) => active)).toEqual([false, false]);
  });
});
