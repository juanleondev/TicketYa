import { randomUUID } from "node:crypto";
import { systemBranches } from "../src/lib/branch-access";
import { openDb } from "../src/lib/db";
import { inTransaction } from "../src/lib/transaction";
import { moveStock, reverseStock, type StockLine, type StockSource } from "../src/services/stock";
import type { Bindings } from "../src/types";
import { type APIRequestContext, test as base, createTwoBranches, errorOf, expect } from "./helpers";

const PATH = "/api/v1/stock";

/** Purchases and the others come later, so the tests call the service, on the database of the Worker. */
const test = base.extend<object, { db: ReturnType<typeof openDb>["db"] }>({
  db: [
    async ({ playwright: _ }, use) => {
      const connectionString = process.env.ERP_E2E_DATABASE_URL ?? "";
      const { db, close } = openDb({ ERP_DB: { connectionString } } as Bindings);
      await use(db);
      await close();
    },
    { scope: "worker" },
  ],
});

type Fixtures = Parameters<typeof createTwoBranches>[0];

async function setUp(newClient: Fixtures, db: ReturnType<typeof openDb>["db"]) {
  const { tenantId, owner, main, north } = await createTwoBranches(newClient);
  const { warehouses } = await (await owner.get("/api/v1/warehouses")).json();
  const [here, there]: string[] = [main, north].map(
    (branch) => warehouses.find((row: { branchId: string }) => row.branchId === branch.id).id,
  );
  const { units } = await (await owner.get("/api/v1/units")).json();
  const add = async (name: string, more = {}) => {
    const data = { name, unitId: units[0].id, ...more };
    const response = await owner.post("/api/v1/products", { data, headers: { "Idempotency-Key": randomUUID() } });
    expect(response.status()).toBe(201);
    return (await response.json()).product;
  };
  const as = <T>(run: (hold: Parameters<typeof moveStock>[0]) => Promise<T>) =>
    inTransaction(db, (tx) => run({ tx, tenantId, userId: "ana", branches: systemBranches() }));
  const move = async (
    productId: string,
    warehouseId: string | undefined,
    reason: StockLine["reason"],
    quantity: string,
    more: Partial<StockLine> = {},
  ) => {
    const source: StockSource = { type: "adjustment", id: randomUUID() };
    const line = { line: "1", productId, warehouseId: warehouseId ?? "", reason, quantity, ...more };
    await as((hold) => moveStock(hold, source, [line]));
    return source;
  };
  const undo = (source: StockSource) => as((hold) => reverseStock(hold, source));
  return { tenantId, owner, main, north, here, there, unit: units[0], add, move, undo };
}

const get = async (client: APIRequestContext, path = "", params: Record<string, string | number> = {}) => {
  const response = await client.get(`${PATH}${path}`, { params });
  expect(response.status()).toBe(200);
  return response.json();
};

test.describe("quantities", () => {
  test("by warehouse, by branch and in the company", async ({ newClient, db }) => {
    const { owner, main, north, here, there, unit, add, move } = await setUp(newClient, db);
    const [nail, tube, tape] = [await add("Clavo", { sku: "CLA-1" }), await add("Tubo"), await add("Cinta")];
    await move(nail.id, here, "purchase", "10.5");
    await move(nail.id, there, "purchase", "4");
    await move(nail.id, here, "sale", "2");
    await move(tube.id, there, "sale", "3");

    const list = await get(owner);
    expect(list).toMatchObject({ page: 1, pageSize: 50, total: 3 });
    const [cinta, clavo, tubo] = list.stock;
    expect(cinta).toEqual({
      product: {
        id: tape.id,
        code: tape.code,
        sku: null,
        barcode: null,
        previousCode: null,
        name: "Cinta",
        active: true,
        unit,
        deletedAt: null,
      },
      quantity: "0.0000",
      warehouses: [],
    });
    expect(clavo).toMatchObject({ product: { id: nail.id, sku: "CLA-1" }, quantity: "12.5000" });
    expect(clavo.warehouses).toHaveLength(2);
    expect(clavo.warehouses).toEqual(
      expect.arrayContaining([
        { warehouseId: here, branchId: main.id, quantity: "8.5000" },
        { warehouseId: there, branchId: north.id, quantity: "4.0000" },
      ]),
    );
    expect(tubo.quantity).toBe("-3.0000");
    expect(await get(owner, `/${nail.id}`)).toEqual(clavo);

    const quantities = async (params: Record<string, string>) =>
      (await get(owner, "", params)).stock.map((row: { product: { name: string }; quantity: string }) => [
        row.product.name,
        Number(row.quantity),
      ]);
    expect(await quantities({ branchId: north.id })).toEqual([
      ["Cinta", 0],
      ["Clavo", 4],
      ["Tubo", -3],
    ]);
    expect(await quantities({ warehouseId: here as string, level: "positive" })).toEqual([["Clavo", 8.5]]);
    expect(await quantities({ level: "negative" })).toEqual([["Tubo", -3]]);
    expect(await quantities({ level: "zero" })).toEqual([["Cinta", 0]]);
    expect(await quantities({ level: "zero", warehouseId: here as string })).toEqual([
      ["Cinta", 0],
      ["Tubo", 0],
    ]);
    expect(await quantities({ q: "cla-1" })).toEqual([["Clavo", 12.5]]);
    // Of a reader: the whole code or nothing. The internal one too.
    expect(await quantities({ code: "cla-1" })).toEqual([["Clavo", 12.5]]);
    expect(await quantities({ code: "cla" })).toEqual([]);
    expect(await quantities({ code: tape.code })).toEqual([["Cinta", 0]]);
    const second = await get(owner, "", { page: 2, pageSize: 2 });
    expect([second.total, second.stock.map((row: { product: { name: string } }) => row.product.name)]).toEqual([
      3,
      ["Tubo"],
    ]);
  });

  test("a warehouse below zero is found, though another has more", async ({ newClient, db }) => {
    const { owner, main, north, here, there, add, move } = await setUp(newClient, db);
    const [nail, tube] = [await add("Clavo"), await add("Tubo")];
    await move(nail.id, here, "purchase", "10");
    await move(nail.id, there, "sale", "5");
    await move(tube.id, here, "purchase", "5");
    await move(tube.id, there, "sale", "5");
    const names = async (params: Record<string, string>) =>
      (await get(owner, "", params)).stock.map((row: { product: { name: string } }) => row.product.name);
    expect(await names({ level: "negative" })).toEqual(["Clavo", "Tubo"]);
    expect(await names({ level: "negative", branchId: north.id })).toEqual(["Clavo", "Tubo"]);
    expect(await names({ level: "negative", branchId: main.id })).toEqual([]);
    expect(await names({ level: "positive" })).toEqual(["Clavo"]);
    expect(await names({ level: "zero" })).toEqual(["Tubo"]);
  });

  test("a service is not a product without stock", async ({ newClient, db }) => {
    const { owner, add } = await setUp(newClient, db);
    const data = { name: "Servicio de prueba", sunatCode: "ZZ" };
    const created = await owner.post("/api/v1/units", { data, headers: { "Idempotency-Key": randomUUID() } });
    await add("Corte de plancha", { unitId: (await created.json()).unit.id });
    await add("Plancha");
    for (const params of [{}, { level: "zero" }]) {
      const { total, stock } = await get(owner, "", params as Record<string, string>);
      expect([total, stock.map((row: { product: { name: string } }) => row.product.name)]).toEqual([1, ["Plancha"]]);
    }
  });

  test("a deactivated product stays in the list while something of it is left", async ({ newClient, db }) => {
    const { owner, here, there, add, move } = await setUp(newClient, db);
    const [left, none, split, deleted] = [await add("A"), await add("B"), await add("C"), await add("D")];
    await move(left.id, here, "purchase", "1");
    // Together they are 0, but there is something to fix in each place.
    await move(split.id, here, "purchase", "5");
    await move(split.id, there, "sale", "5");
    for (const { id } of [left, none, split]) await owner.patch(`/api/v1/products/${id}`, { data: { active: false } });
    await owner.delete(`/api/v1/products/${deleted.id}`);
    const { stock } = await get(owner);
    expect(stock.map((row: { product: { name: string } }) => row.product.name)).toEqual(["A", "C"]);
    expect((await get(owner, `/${none.id}`)).product.active).toBe(false);
    expect(await get(owner, `/${deleted.id}`)).toMatchObject({
      product: { deletedAt: expect.any(String) },
      quantity: "0.0000",
    });
  });
});

test.describe("movements", () => {
  test("of a product in a warehouse, newest first, with what was left", async ({ newClient, db }) => {
    const { owner, main, here, there, unit, add, move, undo } = await setUp(newClient, db);
    const [nail, tube] = [await add("Clavo", { sku: "CLA-1" }), await add("Tubo")];
    await move(nail.id, here, "purchase", "10", { unitCost: "2.5" });
    const sale = await move(nail.id, here, "sale", "4");
    await undo(sale);
    await move(nail.id, there, "purchase", "1");
    await move(tube.id, here, "purchase", "7");
    await owner.patch(`/api/v1/units/${unit.id}`, { data: { name: "Otra" } });

    const { total, movements } = await get(owner, "/movements", { productId: nail.id, warehouseId: here as string });
    expect(total).toBe(3);
    const [undone, sold, bought] = movements;
    expect([undone.balance, sold.balance, bought.balance]).toEqual(["10.0000", "6.0000", "10.0000"]);
    expect(undone).toMatchObject({ quantity: "4.0000", reason: "sale", reversesId: sold.id });
    expect(sold).toEqual({
      id: expect.any(String),
      product: { id: nail.id, code: nail.code, sku: "CLA-1", name: "Clavo" },
      branchId: main.id,
      warehouseId: here,
      quantity: "-4.0000",
      balance: "6.0000",
      unit: { name: unit.name, sunatCode: unit.sunatCode },
      reason: "sale",
      source: { ...sale, line: "1", document: null },
      reversesId: null,
      occurredAt: expect.any(String),
      createdAt: expect.any(String),
      userId: "ana",
      unitCost: null,
    });
    expect(bought.unitCost).toBe("2.5000000");

    expect((await get(owner, "/movements")).total).toBe(5);
    expect((await get(owner, "/movements", { productId: nail.id })).total).toBe(4);
    expect((await get(owner, "/movements", { branchId: main.id })).total).toBe(4);
    const page = await get(owner, "/movements", { pageSize: 2, page: 3 });
    expect([page.total, page.movements.length]).toEqual([5, 1]);
    const today = new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10);
    expect((await get(owner, "/movements", { from: today, to: today })).total).toBe(5);
    expect((await get(owner, "/movements", { to: "2026-01-01" })).total).toBe(0);
    expect((await get(owner, "/movements", { from: "2099-01-01" })).total).toBe(0);
  });

  test("a sale says its series and number", async ({ newClient, db }) => {
    const { owner, main, add } = await setUp(newClient, db);
    const { id: productId } = await add("Clavo");
    const lines = [{ productId, quantity: "2", unitPrice: "12.50" }];
    for (const number of [1, 2]) {
      const response = await owner.post("/api/v1/sales-documents", {
        data: {
          branchId: main.id,
          type: "boleta",
          lines,
          payment: { condition: "cash", payments: [{ method: "cash" }] },
        },
        headers: { "Idempotency-Key": randomUUID() },
      });
      expect(response.status(), await response.text()).toBe(201);
      const { document } = await response.json();
      const { movements } = await get(owner, "/movements", { productId });
      expect(movements).toHaveLength(number);
      expect(movements[0].source).toMatchObject({
        type: "sales_document",
        id: document.id,
        document: { type: "boleta", series: document.series, number: String(number) },
      });
    }
  });

  test("simultaneous ones come in the order the balance changed", async ({ newClient, db }) => {
    const { owner, here, add, move } = await setUp(newClient, db);
    const { id } = await add("Clavo");
    await Promise.all(Array.from({ length: 15 }, () => move(id, here, "purchase", "1")));
    const { movements } = await get(owner, "/movements", { productId: id });
    expect(movements.map((row: { balance: string }) => Number(row.balance))).toEqual(
      Array.from({ length: 15 }, (_, i) => 15 - i),
    );
  });
});

test("everyone sees the quantity of every branch, but only the movements of theirs", async ({
  newClient,
  newBranchClient,
  db,
}) => {
  const { tenantId, main, north, here, there, add, move } = await setUp(newClient, db);
  const { id } = await add("Clavo");
  await move(id, here, "purchase", "10", { unitCost: "2" });
  await move(id, there, "purchase", "5", { unitCost: "2" });
  for (const role of ["sales", "warehouse"] as const) {
    const client = await newBranchClient(tenantId, [main.id], role);
    const [row] = (await get(client)).stock;
    expect([row.quantity, row.warehouses.length]).toEqual(["15.0000", 2]);
    expect((await get(client, `/${id}`)).quantity).toBe("15.0000");
    expect((await get(client, "", { branchId: north.id })).stock[0].quantity).toBe("5.0000");
    expect(JSON.stringify(await get(client))).not.toMatch(/cost/i);

    const { total, movements } = await get(client, "/movements", { productId: id });
    expect([total, movements[0].warehouseId]).toEqual([1, here]);
    expect(movements[0]).not.toHaveProperty("unitCost");
    expect((await get(client, "/movements", { warehouseId: there as string })).total).toBe(0);
    expect(await errorOf(await client.get(`${PATH}/movements`, { params: { branchId: north.id } }))).toEqual([
      403,
      "No tienes acceso a esta sucursal.",
    ]);
  }
  const accountant = await newBranchClient(tenantId, [], "accountant");
  const all = await get(accountant, "/movements");
  expect([all.total, all.movements[0].unitCost]).toEqual([2, "2.0000000"]);

  const nobody = await newBranchClient(tenantId, [], "sales");
  for (const path of ["", `/${id}`, "/movements"]) {
    expect((await nobody.get(`${PATH}${path}`)).status()).toBe(403);
  }
});

test("needs a session, valid filters and a product of the business", async ({ newClient, request, db }) => {
  const { owner, here, main, add, move } = await setUp(newClient, db);
  const { id } = await add("Clavo");
  await move(id, here, "purchase", "10");
  for (const path of ["", `/${id}`, "/movements"]) expect((await request.get(`${PATH}${path}`)).status()).toBe(401);
  for (const path of [
    "?level=low",
    "?branchId=x",
    "?warehouseId=x",
    "?page=0",
    "?pageSize=101",
    "/x",
    "/movements?productId=x",
    "/movements?from=2026-02-31",
    "/movements?from=2026-02-02&to=2026-02-01",
  ]) {
    expect((await owner.get(`${PATH}${path}`)).status(), path).toBe(400);
  }
  expect(await errorOf(await owner.get(`${PATH}/${randomUUID()}`))).toEqual([404, "Producto no encontrado."]);

  const { owner: stranger } = await createTwoBranches(newClient);
  expect((await stranger.get(`${PATH}/${id}`)).status()).toBe(404);
  expect((await get(stranger)).total).toBe(0);
  expect((await get(stranger, "", { warehouseId: here as string })).total).toBe(0);
  expect((await get(stranger, "/movements", { productId: id })).total).toBe(0);
  expect((await get(stranger, "/movements", { branchId: main.id })).total).toBe(0);
});
