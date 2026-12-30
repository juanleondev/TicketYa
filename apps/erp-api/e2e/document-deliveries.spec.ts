import { randomUUID } from "node:crypto";
import { type APIRequestContext, createTwoBranches, errorOf, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/sales-documents";
const UNKNOWN = "01900000-0000-7000-8000-00000000ffff";

async function setUp(newClient: Parameters<typeof createTwoBranches>[0]) {
  const tenant = await createTwoBranches(newClient);
  const issue = async (scenario = "accepted") => {
    const response = await tenant.owner.post(PATH, {
      headers: { "Idempotency-Key": randomUUID() },
      data: {
        branchId: tenant.main.id,
        type: "boleta",
        lines: [{ description: `Taladro [sunat:${scenario}]`, quantity: "1", unitPrice: "118" }],
        payment: { condition: "cash", payments: [{ method: "cash" }] },
      },
    });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).document.id as string;
  };
  return { ...tenant, issue };
}
const give = (client: APIRequestContext, id: string, data: object = { method: "a4" }, key: string = randomUUID()) =>
  client.post(`${PATH}/${id}/deliveries`, { data, headers: { "Idempotency-Key": key } });
const listed = async (client: APIRequestContext, id: string) => {
  const response = await client.get(`${PATH}/${id}/deliveries`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).deliveries;
};

test("each time it is printed is kept, with who did it", async ({ newClient }) => {
  const { owner, issue } = await setUp(newClient);
  const id = await issue();
  expect(await listed(owner, id)).toEqual([]);
  const first = await give(owner, id);
  expect(first.status(), await first.text()).toBe(201);
  const { delivery } = await first.json();
  expect(delivery).toEqual({ id: expect.any(String), method: "a4", at: expect.any(String), by: expect.any(String) });
  const key = randomUUID();
  const second = await give(owner, id, { method: "80mm" }, key);
  const again = await give(owner, id, { method: "80mm" }, key);
  expect(await again.json()).toEqual(await second.json());
  expect(await listed(owner, id)).toEqual([delivery, (await second.json()).delivery]);
  const log = await (await owner.get(`/api/v1/audit-log?entity=sales_document&entityId=${id}`)).json();
  expect(log.entries.filter(({ action }: { action: string }) => action === "sales_document.delivered")).toHaveLength(2);
});

test("what is not valid is not given", async ({ newClient }) => {
  const { owner, issue } = await setUp(newClient);
  const id = await issue("rejected");
  await expect
    .poll(async () => (await (await owner.get(`${PATH}/${id}`)).json()).document.status, { timeout: 20_000 })
    .toBe("rejected");
  expect(await errorOf(await give(owner, id))).toEqual([
    409,
    "Este comprobante ya no se puede entregar. Actualiza la página para ver qué pasó.",
  ]);
  expect(await listed(owner, id)).toEqual([]);
  expect((await owner.post(`${PATH}/${id}/deliveries`, { data: { method: "a4" } })).status()).toBe(400);
  for (const data of [{}, { method: "fax" }, { method: "a4", at: "2026-01-01" }]) {
    expect((await give(owner, id, data)).status()).toBe(400);
  }
});

test("who may give it, and only what they can read", async ({ newClient, newBranchClient, request }) => {
  const { owner, tenantId, main, north, issue } = await setUp(newClient);
  const id = await issue();
  expect((await give(await newBranchClient(tenantId, [main.id], "sales"), id)).status()).toBe(201);
  // The accountant only reads that branch, and prints there too.
  expect((await give(await newBranchClient(tenantId, [north.id], "accountant"), id)).status()).toBe(201);
  const warehouse = await newBranchClient(tenantId, [main.id], "warehouse");
  expect((await give(warehouse, id)).status()).toBe(403);
  expect(await listed(warehouse, id)).toHaveLength(2);

  const elsewhere = await newBranchClient(tenantId, [north.id], "sales");
  const stranger = await newClient(newTenantId(), "owner");
  for (const [client, wanted] of [
    [elsewhere, id],
    [stranger, id],
    [owner, UNKNOWN],
  ] as const) {
    const notFound = [404, "Comprobante no encontrado."];
    expect(await errorOf(await give(client, wanted))).toEqual(notFound);
    expect(await errorOf(await client.get(`${PATH}/${wanted}/deliveries`))).toEqual(notFound);
  }
  expect((await request.post(`${PATH}/${id}/deliveries`, { data: { method: "a4" } })).status()).toBe(401);
  expect(await listed(owner, id)).toHaveLength(2);
});
