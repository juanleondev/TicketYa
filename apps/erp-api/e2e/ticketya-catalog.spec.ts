import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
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

/** What a register downloads. */
async function register({ owner }: Business) {
  const { registers } = await (await owner.pos.get("/api/v1/admin/registers")).json();
  const activated = await owner.pos.post(`/api/v1/admin/registers/${registers[0].id}/activate`);
  const { deviceToken } = await activated.json();
  return async () => {
    const response = await owner.pos.get("/api/v1/pos/catalog?cursor=0&limit=1000", {
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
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

test("the feed is not a route of the ERP", async ({ request }) => {
  for (const path of ["/api/v1/catalog/changes", "/api/v1/changes", "/api/catalog"]) {
    expect((await request.get(path)).status()).toBeGreaterThanOrEqual(401);
  }
});
