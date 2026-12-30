import { randomUUID } from "node:crypto";
import type { FullConfig } from "@playwright/test";
import { type Business, expect, openErp, test, ticketyaSql } from "./ticketya";

/**
 * From the register to the stock of the ERP, through the real API of TicketYa and its queue. What comes
 * repeated, out of order or wrong is in test/register-sales.test.ts.
 */
async function setUp(config: FullConfig, business: Business) {
  const { tenantId, owner } = business;
  await openErp(business);
  const read = async (path: string) => {
    const response = await owner.erp.get(path);
    expect(response.status(), await response.text()).toBe(200);
    return response.json();
  };
  const post = async (path: string, data: object) => {
    const response = await owner.erp.post(path, { data, headers: { "Idempotency-Key": randomUUID() } });
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  };
  const sql = (text: string) => ticketyaSql(config, text);

  const { registers } = await (await owner.pos.get("/api/v1/admin/registers")).json();
  const [register] = registers;
  const activated = await owner.pos.post(`/api/v1/admin/registers/${register.id}/activate`);
  expect(activated.status()).toBe(200);
  const headers = { Authorization: `Bearer ${(await activated.json()).deviceToken}` };
  const pos = await (await owner.pos.get("/api/v1/pos/bootstrap", { headers })).json();

  // The copy that TicketYa's catalog source makes, written by hand: ticketya-catalog.spec.ts tests the real one.
  const [unit] = (await read("/api/v1/units")).units;
  const { product } = await post("/api/v1/products", { name: "Taladro percutor", unitId: unit.id });
  const [connector, copy] = [randomUUID(), randomUUID()];
  await sql(
    `INSERT INTO connector (id, tenant_id, name, type, config, status, created_at, updated_at) VALUES ('${connector}', '${tenantId}', 'ERP', 'rest_api', '{"provider":"erp","revision":0}', 'active', 0, 0)`,
  );
  await sql(
    `INSERT INTO product (id, tenant_id, connector_id, external_id, name, price, search_text, version, created_at, updated_at) VALUES ('${copy}', '${tenantId}', '${connector}', '${product.id}', 'Taladro percutor', 25990, 'taladro', 1, 0, 0)`,
  );

  let number = 0;
  const sell = async (quantity: number) => {
    number += 1;
    const item = { id: randomUUID(), description: "Taladro percutor", quantity, unitPrice: 25_990, discount: 990 };
    const extra = { id: randomUUID(), productId: null, description: "Broca", quantity: 1, unitPrice: 500, discount: 0 };
    const amount = quantity * 25_990 - 990 + 500;
    const cash = pos.paymentMethods.find((method: { kind: string }) => method.kind === "cash");
    const note = {
      id: randomUUID(),
      storeId: pos.store.id,
      registerId: register.id,
      series: pos.register.series,
      number,
      sellerId: owner.id,
      items: [{ ...item, productId: copy }, extra],
      payments: [{ id: randomUUID(), paymentMethodId: cash.id, amount }],
      issuedAt: new Date().toISOString(),
    };
    const response = await owner.pos.post("/api/v1/pos/sale-notes", { headers, data: { saleNotes: [note] } });
    expect(await response.json()).toEqual({ accepted: [note.id], rejected: [] });
    return note.id;
  };
  const voidSale = async (id: string) => {
    const data = { reason: "El cliente devolvió la compra" };
    expect((await owner.pos.post(`/api/v1/admin/sale-notes/${id}/void`, { data })).status()).toBe(200);
  };
  const movements = async () =>
    (await read("/api/v1/stock/movements")).movements.map(
      (row: { quantity: string; balance: string; reason: string }) => `${row.reason} ${row.quantity} = ${row.balance}`,
    );
  const sources = async () =>
    (await read("/api/v1/stock/movements")).movements.map(({ source }: { source: object }) => source);
  const unconfirmed = async () =>
    (await sql(`SELECT id FROM domain_event WHERE tenant_id = '${tenantId}' AND confirmed_at IS NULL`)).length;
  const branch = (await read("/api/v1/branches")).branches[0];
  const link = async (storeId: string) =>
    expect((await owner.erp.patch(`/api/v1/branches/${branch.id}`, { data: { storeId } })).status()).toBe(200);
  const actions = async () =>
    (await read("/api/v1/audit-log?entity=register_sale")).entries.map(({ action }: { action: string }) => action);
  const { series } = pos.register;
  return { series, sql, sell, voidSale, movements, sources, unconfirmed, actions, link: () => link(pos.store.id) };
}

const soon = { timeout: 30_000 };

test("a sale takes its stock once and its void gives it back, and TicketYa stops sending them", async ({
  newBusiness,
}, { config }) => {
  const business = await newBusiness();
  const { tenantId } = business;
  const { series, sql, sell, voidSale, movements, sources, unconfirmed, link } = await setUp(config, business);
  await link();
  const id = await sell(2);
  await expect.poll(movements, soon).toEqual(["sale -2.0000 = -2.0000"]);
  expect(await sources()).toMatchObject([
    { type: "sale_note", id, document: { type: "sale_note", series, number: "1" } },
  ]);
  await expect.poll(unconfirmed, soon).toBe(0);

  // As if the confirmation had been lost: TicketYa sends the same message again, and gets it confirmed again.
  await sql(`UPDATE domain_event SET confirmed_at = NULL, next_delivery_at = 1 WHERE tenant_id = '${tenantId}'`);
  await sell(1);
  await expect.poll(unconfirmed, soon).toBe(0);
  expect(await movements()).toEqual(["sale -1.0000 = -3.0000", "sale -2.0000 = -2.0000"]);

  await voidSale(id);
  await expect.poll(async () => (await movements())[0], soon).toBe("sale 2.0000 = -1.0000");
  await expect.poll(unconfirmed, soon).toBe(0);
});

test("a sale of a store without a branch is kept, and takes its stock after linking it", async ({ newBusiness }, {
  config,
}) => {
  const { sell, movements, unconfirmed, actions, link } = await setUp(config, await newBusiness());
  await sell(3);
  await expect.poll(unconfirmed, soon).toBe(0);
  expect(await actions()).toEqual(["register_sale.received"]);
  expect(await movements()).toEqual([]);

  await link();
  await expect.poll(movements, soon).toEqual(["sale -3.0000 = -3.0000"]);
  expect(await actions()).toEqual(["register_sale.settled", "register_sale.received"]);
});
