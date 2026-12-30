import { randomUUID } from "node:crypto";
import { schema } from "@ticketya/erp-db";
import { createTestDatabase, type TestDatabase } from "@ticketya/erp-db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { systemBranches } from "../src/lib/branch-access";
import { openDb } from "../src/lib/db";
import { createBranch } from "../src/services/branches";
import { units } from "../src/services/product-catalogs";
import { createProduct } from "../src/services/products";
import { moveStock } from "../src/services/stock";
import { checkStock, listMovements, listStock } from "../src/services/stock-reads";
import { createTenant, env, writeAs } from "./helpers";

const { exchangeRate, stockBalance, stockMovement, warehouse } = schema;

// Its own database: the check reads every business, and these tests break some.
let database: TestDatabase;
let connection: ReturnType<typeof openDb>;
beforeAll(async () => {
  database = await createTestDatabase();
  connection = openDb({ ...env, ERP_DB: { connectionString: database.url } });
});
afterAll(async () => {
  await connection.close();
  await database.drop();
});
afterEach(() => void vi.restoreAllMocks());

async function setUp() {
  const { db } = connection;
  const { tenantId } = await createTenant(db);
  await writeAs(db, tenantId, (w) => createBranch(w, { name: "Centro", establishmentCode: "0000" }));
  const [place] = await db.select().from(warehouse).where(eq(warehouse.tenantId, tenantId));
  const unit = await writeAs(db, tenantId, (w) => units.create(w, { name: "Unidad", sunatCode: "NIU" }));
  const product = await writeAs(db, tenantId, (w) => createProduct(w, ["owner"], { name: "Clavo", unitId: unit.id }));
  const warehouseId = place?.id ?? "";
  const buy = () =>
    writeAs(db, tenantId, (w) =>
      moveStock(w, { type: "purchase", id: randomUUID() }, [
        { line: "1", productId: product.id, warehouseId, reason: "purchase", quantity: "2" },
      ]),
    );
  return { db, tenantId, unit, product, warehouseId, buy };
}

describe("checkStock", () => {
  it("finds nothing while everyone sells", async () => {
    const { db, buy } = await setUp();
    await checkStock(db);
    let busy = true;
    const work = Promise.all(Array.from({ length: 20 }, buy)).finally(() => {
      busy = false;
    });
    while (busy) await checkStock(db);
    await work;
    await checkStock(db);
  });

  it("names what does not match, and corrects nothing", async () => {
    const { db, tenantId, product, warehouseId, buy } = await setUp();
    await buy();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const ofTenant = eq(stockBalance.tenantId, tenantId);
    const wrong = async (values: Partial<typeof stockBalance.$inferInsert>) => {
      await db.update(stockBalance).set(values).where(ofTenant);
      await expect(checkStock(db)).rejects.toThrow("1 stock balances do not match their movements");
      expect(log).toHaveBeenLastCalledWith(
        `Stock does not match: tenant ${tenantId} product ${product.id} warehouse ${warehouseId}`,
      );
      expect((await db.select().from(stockBalance).where(ofTenant))[0]).toMatchObject(values);
      await db.update(stockBalance).set({ quantity: "2", lastSequence: 1 }).where(ofTenant);
      await checkStock(db);
    };
    await wrong({ quantity: "2.0001" });
    await wrong({ lastSequence: 2 });

    // A movement that did not go through `moveStock`.
    const [row] = await db.select().from(stockMovement).where(eq(stockMovement.tenantId, tenantId));
    if (!row) throw new Error("no movement");
    await db.insert(stockMovement).values({ ...row, id: randomUUID(), sourceId: "by hand", sequence: 3 });
    await expect(checkStock(db)).rejects.toThrow();
    await db.update(stockBalance).set({ quantity: "4", lastSequence: 3 }).where(ofTenant);
    // The sum is right, but one is missing.
    await expect(checkStock(db)).rejects.toThrow();
  });

  it("runs once a day, and does not stop the exchange rate", async () => {
    // The previous test left a business that does not match.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { db, tenantId } = await setUp();
    const bindings = { ...env, ERP_DB: { connectionString: database.url } };
    const run = (hour: string) =>
      worker.scheduled({ scheduledTime: Date.parse(`2026-12-30T${hour}:00:00Z`) } as ScheduledController, bindings);
    await run("12");
    await run("14");
    const { tenantId: later } = await createTenant(db);
    await expect(run("17")).rejects.toThrow("do not match");
    for (const id of [tenantId, later]) {
      expect(await db.$count(exchangeRate, eq(exchangeRate.tenantId, id))).toBe(1);
    }
  });
});

it("lists stock and movements fast with 12,500 products and 100,000 movements", async () => {
  const { db, tenantId, unit, product, warehouseId } = await setUp();
  await db.execute(sql`insert into product (id, tenant_id, code, name, unit_id, search_text)
    select gen_random_uuid(), ${tenantId}, n, 'Tubo ' || n, ${unit.id}, 'tubo ' || n from generate_series(2, 12500) n`);
  await db.execute(sql`insert into stock_balance (id, tenant_id, product_id, warehouse_id, quantity, last_sequence)
    select gen_random_uuid(), tenant_id, id, ${warehouseId}, 8, 8 from product where tenant_id = ${tenantId}`);
  await db.execute(sql`insert into stock_movement (id, tenant_id, product_id, warehouse_id, sequence, quantity, balance,
      unit_name, unit_sunat_code, reason, source_type, source_id, source_line, occurred_at)
    select gen_random_uuid(), tenant_id, id, ${warehouseId}, n, 1, n, 'Unidad', 'NIU', 'purchase', 'purchase', id, n, now()
    from product, generate_series(1, 8) n where tenant_id = ${tenantId}`);
  await db.execute(sql`analyze product, stock_balance, stock_movement`);
  const page = { page: 1, pageSize: 50 };
  const branches = systemBranches();
  const queries = {
    stock: () => listStock(db, tenantId, branches, page),
    search: () => listStock(db, tenantId, branches, { ...page, q: "tubo 77", level: "positive" }),
    "last page": () => listStock(db, tenantId, branches, { ...page, page: 250 }),
    kardex: () => listMovements(db, tenantId, branches, ["owner"], { ...page, productId: product.id }),
    movements: () => listMovements(db, tenantId, branches, ["owner"], page),
  };
  for (const [name, query] of Object.entries(queries)) {
    const start = performance.now();
    expect((await query()).total, name).toBeGreaterThan(0);
    expect(performance.now() - start, name).toBeLessThan(1000);
  }
  // Loading the rows takes from 17 to over 60 seconds in CI. What is measured are the queries.
}, 180_000);
