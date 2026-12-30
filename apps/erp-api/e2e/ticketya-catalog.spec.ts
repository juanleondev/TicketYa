import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { systemBranches } from "../src/lib/branch-access";
import { openDb } from "../src/lib/db";
import { inTransaction } from "../src/lib/transaction";
import { moveStock } from "../src/services/stock";
import type { Bindings } from "../src/types";
import { type Business, expect, openErp, setErp, test, ticketyaSql } from "./ticketya";

/** The ERP answers through the service binding; TicketYa's queue and cron are the real ones of `wrangler dev`. */
const CONNECTORS = "/api/v1/admin/connectors";

async function newProduct(erp: APIRequestContext, data: object) {
  const units = await erp.get("/api/v1/units");
  let [unit] = (await units.json()).units ?? [];
  if (!unit) {
    const created = await erp.post("/api/v1/units", { data: { name: "Unidad", sunatCode: "NIU" } });
    expect(created.status()).toBe(201);
    unit = (await created.json()).unit;
  }
  const response = await erp.post("/api/v1/products", {
    data: { unitId: unit.id, ...data },
    headers: { "Idempotency-Key": randomUUID() },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).product;
}

/** Headers of the device of a register; without an id, of the first one. */
async function device({ owner }: Business, id?: string) {
  const { registers } = await (await owner.pos.get("/api/v1/admin/registers")).json();
  const activated = await owner.pos.post(`/api/v1/admin/registers/${id ?? registers[0].id}/activate`);
  const { deviceToken } = await activated.json();
  return { Authorization: `Bearer ${deviceToken}` };
}

/** What a register downloads. */
async function register(business: Business) {
  const headers = await device(business);
  return async () => {
    const response = await business.owner.pos.get("/api/v1/pos/catalog?cursor=0&limit=1000", { headers });
    expect(response.status()).toBe(200);
    const { products } = await response.json();
    return products.filter((item: { deleted: boolean }) => !item.deleted) as Array<{
      externalId: string;
      name: string;
      price: number;
      active: boolean;
    }>;
  };
}

/** The first sync of a new business may still be running. */
const connect = (business: Business) =>
  expect.poll(async () => (await business.owner.pos.put(`${CONNECTORS}/erp`)).status(), { timeout: 30_000 }).toBe(200);

const erpConnector = async ({ owner }: Business) => {
  const { connectors } = await (await owner.pos.get(CONNECTORS)).json();
  return connectors.find((connector: { provider: string }) => connector.provider === "erp");
};

test("a price changed in the ERP reaches the register", async ({ newBusiness }, info) => {
  const business = await newBusiness();
  const { owner, tenantId } = business;
  await openErp(business);
  const hammer = await newProduct(owner.erp, { name: "Martillo de uña", listPrice: "25.00" });
  const saw = await newProduct(owner.erp, { name: "Sierra de mano" });
  const pull = await register(business);

  await connect(business);
  await expect.poll(async () => (await pull()).length, { timeout: 30_000 }).toBe(2);
  expect((await pull()).find((item) => item.externalId === hammer.id)).toMatchObject({ price: 2500, active: true });
  expect((await pull()).find((item) => item.externalId === saw.id)).toMatchObject({ active: false });

  const changed = await owner.erp.patch(`/api/v1/products/${hammer.id}`, { data: { listPrice: "27.90" } });
  expect(changed.status()).toBe(200);
  // The notice arrives after the answer to whoever saved it.
  const noticed = `SELECT json_extract(config, '$.erp.changedAt') > json_extract(config, '$.erp.startedAt') AS noticed
    FROM connector WHERE id = 'erp_${tenantId}'`;
  await expect.poll(() => ticketyaSql(info.config, noticed)).toContain("[[1]]");

  const { id } = await erpConnector(business);
  await expect
    .poll(async () => (await owner.pos.post(`${CONNECTORS}/${id}/sync`)).status(), { timeout: 30_000 })
    .toBe(202);
  await expect
    .poll(async () => (await pull()).find((item) => item.externalId === hammer.id)?.price, { timeout: 30_000 })
    .toBe(2790);
});

test("the ERP is refused as a source without products for sale, without the ERP and without a session", async ({
  newBusiness,
  playwright,
}, info) => {
  const business = await newBusiness();
  await openErp(business);
  await expect
    .poll(async () => (await business.owner.pos.put(`${CONNECTORS}/erp`)).status(), { timeout: 30_000 })
    .toBe(422);
  expect((await erpConnector(business)).status).toBe("paused");
  await setErp(info.config, business.tenantId, false);
  expect((await business.owner.pos.put(`${CONNECTORS}/erp`)).status()).toBe(409);

  const anonymous = await playwright.request.newContext({ baseURL: info.config.metadata.ticketyaUrl });
  expect((await anonymous.put(`${CONNECTORS}/erp`, { headers: { Origin: "http://localhost:3000" } })).status()).toBe(
    401,
  );
  await anonymous.dispose();
});

/** The routes that move stock come later, so it is done with the service, on the database of the Worker. */
async function receive(tenantId: string, lines: Array<{ productId: string; warehouseId: string; quantity: string }>) {
  const { db, close } = openDb({ ERP_DB: { connectionString: process.env.ERP_E2E_DATABASE_URL ?? "" } } as Bindings);
  try {
    await inTransaction(db, (tx) =>
      moveStock(
        { tx, tenantId, userId: "ana", branches: systemBranches() },
        { type: "adjustment", id: randomUUID() },
        lines.map((line, index) => ({ line: String(index), reason: "purchase", unitCost: "19.87", ...line })),
      ),
    );
  } finally {
    await close();
  }
}

test("two registers in different branches see their own stock", async ({ newBusiness }) => {
  const business = await newBusiness();
  const { owner, tenantId } = business;
  await openErp(business);
  const hammer = await newProduct(owner.erp, { name: "Martillo de uña", listPrice: "25.00" });
  await connect(business);

  const { store } = await (await owner.pos.post("/api/v1/admin/stores", { data: { name: "Norte" } })).json();
  const added = await owner.pos.post("/api/v1/admin/registers", {
    data: { storeId: store.id, name: "Caja Norte", series: "NV02" },
  });
  expect(added.status()).toBe(201);
  const { stores } = await (await owner.erp.get("/api/v1/stores")).json();
  const first = stores.find(({ id }: { id: string }) => id !== store.id);
  const { branches } = await (await owner.erp.get("/api/v1/branches")).json();
  await owner.erp.patch(`/api/v1/branches/${branches[0].id}`, { data: { name: "Centro", storeId: first.id } });
  const north = { name: "Norte", establishmentCode: "0001", storeId: store.id };
  expect((await owner.erp.post("/api/v1/branches", { data: north })).status()).toBe(201);
  const { warehouses } = await (await owner.erp.get("/api/v1/warehouses")).json();
  const [here, there] = [true, false].map(
    (main) => warehouses.find((row: { branchId: string }) => (row.branchId === branches[0].id) === main).id,
  );
  await receive(tenantId, [
    { productId: hammer.id, warehouseId: here, quantity: "7" },
    { productId: hammer.id, warehouseId: there, quantity: "2.5" },
  ]);

  const { registers } = await (await owner.pos.get("/api/v1/admin/registers")).json();
  const ofStore = (storeId: string) => registers.find((row: { storeId: string }) => row.storeId === storeId).id;
  const [main, other] = [await device(business, ofStore(first.id)), await device(business, ofStore(store.id))];
  let productId = "";
  await expect
    .poll(
      async () => {
        const pulled = await owner.pos.get("/api/v1/pos/catalog?cursor=0&limit=1000", { headers: main });
        const { products } = await pulled.json();
        productId = products.find((item: { externalId: string }) => item.externalId === hammer.id)?.id ?? "";
        return productId;
      },
      { timeout: 30_000 },
    )
    .not.toBe("");
  const open = async (headers: { Authorization: string }) => {
    const answer = await owner.pos.post("/api/v1/pos/live-products", { data: { productIds: [productId] }, headers });
    expect(answer.status()).toBe(200);
    return answer.json();
  };
  const seen = {
    available: true,
    products: [{ price: 2500, stock: 7, otherBranches: [{ name: "Norte", stock: 2.5 }] }],
  };
  expect(await open(main)).toMatchObject(seen);
  expect(await open(other)).toMatchObject({
    products: [{ stock: 2.5, otherBranches: [{ name: "Centro", stock: 7 }] }],
  });
  expect(JSON.stringify([await open(main), await open(other)])).not.toMatch(/19[.]87|cost/i);

  // The price changes, and the register sees it before any sync.
  await owner.erp.patch(`/api/v1/products/${hammer.id}`, { data: { listPrice: "27.90" } });
  expect(await open(main)).toMatchObject({ products: [{ price: 2790 }] });
});

test("the feed is not a route of the ERP", async ({ request }) => {
  for (const path of ["/api/v1/catalog/changes", "/api/v1/catalog/lookup", "/api/v1/changes", "/api/catalog"]) {
    expect((await request.get(path)).status()).toBeGreaterThanOrEqual(401);
  }
});
