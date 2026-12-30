import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { type APIRequestContext, createTwoBranches, errorOf, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/sales-documents";
const UNKNOWN = "01900000-0000-7000-8000-00000000ffff";
const VOID = { reason: "Error en el RUC", notDelivered: true, goodsLeft: false };
const NOTE = { reasonCode: "06", reason: "Devolvió todo", returnsGoods: true };

const send = (client: APIRequestContext, path: string, data: object, key: string = randomUUID()) =>
  client.post(`/api/v1/${path}`, { data, headers: { "Idempotency-Key": key } });
const ask = (client: APIRequestContext, id: string, data: object = VOID, key?: string) =>
  send(client, `sales-documents/${id}/void`, data, key);

async function created(request: ReturnType<typeof send>) {
  const response = await request;
  expect(response.status(), await response.text()).toBe(201);
  return Object.values(await response.json())[0] as { id: string } & Record<string, unknown>;
}

const read = async (client: APIRequestContext, id: string) =>
  (await (await client.get(`${PATH}/${id}`)).json()).document;

async function until(client: APIRequestContext, id: string, status: string) {
  await expect.poll(async () => (await read(client, id)).status, { timeout: 20_000 }).toBe(status);
}

/** SUNAT gives a ticket and is asked for it a minute later: a person does not have to wait that long. */
async function untilVoid(client: APIRequestContext, id: string, status: string) {
  const now = async () => (await read(client, id)).void.status;
  await expect.poll(now, { timeout: 20_000 }).toBe("processing");
  expect((await client.post(`${PATH}/${id}/void/sending/retry`)).status()).toBe(202);
  await expect.poll(now, { timeout: 20_000 }).toBe(status);
}

/** Runs one statement on the database: what no endpoint can do, such as making time pass. */
async function query(text: string, values: unknown[]) {
  const client = new Client({ connectionString: process.env.ERP_E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(text, values);
  } finally {
    await client.end();
  }
}

/** Sales on credit of 3 nails at S/ 10, that SUNAT accepts. */
async function setUp(newClient: Parameters<typeof createTwoBranches>[0]) {
  const tenant = await createTwoBranches(newClient);
  const { owner, main } = tenant;
  const { units } = await (await owner.get("/api/v1/units")).json();
  const unitId = units.find((row: { sunatCode: string }) => row.sunatCode === "NIU").id;
  const nail = await created(send(owner, "products", { name: "Clavo", sku: "CLA", unitId }));
  const customer = await created(
    send(owner, "parties", {
      docType: "ruc",
      docNumber: "20999999027",
      name: "Cliente S.A.",
      isCustomer: true,
      creditLimit: "1000",
      paymentTermDays: 30,
    }),
  );
  const accepted = async (more: object = {}) => {
    const lines = [{ productId: nail.id, quantity: "3", unitPrice: "10" }];
    const sale = {
      branchId: main.id,
      type: "factura",
      customerId: customer.id,
      lines,
      payment: { condition: "credit" },
    };
    const { id } = await created(send(owner, "sales-documents", { ...sale, ...more }));
    await until(owner, id, "accepted");
    return id;
  };
  return { ...tenant, nail, accepted };
}

for (const type of ["factura", "boleta"]) {
  test(`voids a ${type}: the goods come back and nothing is owed`, async ({ newClient }) => {
    const { owner, nail, accepted } = await setUp(newClient);
    const id = await accepted({ type });
    expect((await read(owner, id)).void).toBeNull();
    const response = await ask(owner, id, { ...VOID, reason: " Error  en el RUC " });
    expect([response.status(), await response.json()]).toEqual([
      201,
      { void: { status: "pending", reason: "Error en el RUC", goodsLeft: false, requestedAt: expect.any(String) } },
    ]);
    await untilVoid(owner, id, "done");
    expect(await read(owner, id)).toMatchObject({
      status: "voided",
      total: "30.00",
      void: { status: "done" },
      payment: { credited: "30.00", balance: "0.00", toReturn: "0.00" },
    });
    const { movements } = await (await owner.get(`/api/v1/stock/movements?productId=${nail.id}`)).json();
    expect(movements.map((row: { quantity: string }) => row.quantity)).toEqual(["3.0000", "-3.0000"]);
    const { sending } = await (await owner.get(`${PATH}/${id}/void/sending`)).json();
    expect(sending).toMatchObject({ status: "done", nextTryAt: null, hash: expect.any(String) });
    expect(sending.attempts.map((row: Record<string, string>) => `${row.kind}:${row.outcome}`)).toEqual([
      "send:processing",
      "lookup:voided",
    ]);
    expect(sending.attempts[1].hasReceipt).toBe(true);
    // It is over: neither again, nor a credit note.
    expect((await ask(owner, id)).status()).toBe(409);
    expect((await send(owner, `sales-documents/${id}/credit-notes`, NOTE)).status()).toBe(409);
    expect((await owner.get(`${PATH}/${id}/creditable`)).status()).toBe(409);
    expect((await owner.post(`${PATH}/${id}/void/sending/retry`)).status()).toBe(409);
  });
}

test("one that SUNAT refuses leaves the document valid, and it can be credited", async ({ newClient }) => {
  const { owner, accepted } = await setUp(newClient);
  const id = await accepted();
  await created(ask(owner, id, { ...VOID, reason: "Error [sunat:refused]" }));
  await untilVoid(owner, id, "refused");
  expect(await read(owner, id)).toMatchObject({ status: "accepted", payment: { credited: "0.00", balance: "30.00" } });
  await created(send(owner, `sales-documents/${id}/credit-notes`, NOTE));
  expect(await errorOf(await ask(owner, id))).toEqual([
    409,
    "Este comprobante tiene una nota de crédito, así que no se puede anular.",
  ]);
});

test("one that SUNAT refuses is in what has to be looked at, in the branches of each user", async ({
  newClient,
  newBranchClient,
}) => {
  const { tenantId, main, north, owner, accepted } = await setUp(newClient);
  const id = await accepted();
  await created(ask(owner, id, { ...VOID, reason: "Error [sunat:refused]" }));
  await untilVoid(owner, id, "refused");
  const look = async (client: APIRequestContext, query = "") => {
    const { total, voidTotal, voids } = await (await client.get(`/api/v1/sunat-attention${query}`)).json();
    expect([total, voidTotal]).toEqual([0, voids.length]);
    return voids;
  };
  const mine = [
    {
      documentId: id,
      branchId: main.id,
      type: "factura",
      series: "F001",
      number: 1,
      customerName: "Cliente S.A.",
      issueDate: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
      lastDay: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
      status: "refused",
      issues: [{ code: expect.any(String), message: expect.any(String) }],
    },
  ];
  expect(await look(owner)).toEqual(mine);
  expect(await look(await newBranchClient(tenantId, [main.id], "sales"))).toEqual(mine);
  expect(await look(await newBranchClient(tenantId, [north.id], "sales"))).toEqual([]);
  expect(await look(owner, `?branchId=${north.id}`)).toEqual([]);
  expect(await look(await newClient(newTenantId(), "owner"))).toEqual([]);
  // Credited: there is nothing more to do.
  await created(send(owner, `sales-documents/${id}/credit-notes`, NOTE));
  expect(await look(owner)).toEqual([]);
});

test("one with wrong data waits for the owner, who tries again", async ({ newClient }) => {
  const { owner, accepted } = await setUp(newClient);
  const id = await accepted();
  await created(ask(owner, id, { ...VOID, reason: "Error [sunat:invalid]" }));
  await expect.poll(async () => (await read(owner, id)).void.status, { timeout: 20_000 }).toBe("needs_fix");
  expect(await errorOf(await send(owner, `sales-documents/${id}/credit-notes`, NOTE))).toEqual([
    409,
    "Este comprobante tiene una anulación en curso.",
  ]);
  expect((await owner.post(`${PATH}/${id}/void/sending/retry`)).status()).toBe(202);
  const calls = async () => (await (await owner.get(`${PATH}/${id}/void/sending`)).json()).sending.attempts.length;
  await expect.poll(calls, { timeout: 20_000 }).toBe(2);
});

test("only what SUNAT accepted", async ({ newClient }) => {
  const { owner, accepted } = await setUp(newClient);
  const id = await accepted();
  await query("update sales_document set status = 'rejected' where id = $1", [id]);
  expect(await errorOf(await ask(owner, id))).toEqual([409, "Solo puedes anular un comprobante que SUNAT aceptó."]);
});

test("what was printed for the customer is credited, and what is being voided is not printed", async ({
  newClient,
}) => {
  const { owner, accepted } = await setUp(newClient);
  const print = (id: string) => send(owner, `sales-documents/${id}/deliveries`, { method: "a4" });
  const given = await accepted();
  await created(print(given));
  expect(await errorOf(await ask(owner, given))).toEqual([
    409,
    "Este comprobante ya se entregó al cliente, así que no se puede anular. Emite una nota de crédito.",
  ]);
  await created(send(owner, `sales-documents/${given}/credit-notes`, NOTE));

  const kept = await accepted();
  await created(ask(owner, kept, { ...VOID, reason: "Error [sunat:refused]" }));
  expect(await errorOf(await print(kept))).toEqual([
    409,
    "Este comprobante tiene una anulación en curso, así que no se puede entregar.",
  ]);
  expect((await owner.post(`/api/v1/sales-documents/${kept}/link`)).status()).toBe(409);
  // SUNAT refused it, so the document is as good as before.
  await untilVoid(owner, kept, "refused");
  await created(print(kept));

  // Its link gives it too.
  const linked = await accepted();
  await created(owner.post(`/api/v1/sales-documents/${linked}/link`));
  expect((await ask(owner, linked)).status()).toBe(409);

  // At once, only one of the two.
  const both = await accepted();
  const statuses = (await Promise.all([print(both), ask(owner, both)])).map((response) => response.status());
  expect(statuses.sort()).toEqual([201, 409]);
});

test("only the owner, in their branches and their business", async ({ request, newClient, newBranchClient }) => {
  const { tenantId, main, north, owner, accepted } = await setUp(newClient);
  const id = await accepted();
  const calls = (client: APIRequestContext, document = id) => [
    ask(client, document),
    client.post(`${PATH}/${document}/void/sending/retry`),
    client.get(`${PATH}/${document}/void/sending`),
  ];
  const statuses = async (client: APIRequestContext, document?: string) =>
    (await Promise.all(calls(client, document))).map((response) => response.status());
  expect(await statuses(request)).toEqual([401, 401, 401]);
  // There is no void yet.
  expect((await owner.get(`${PATH}/${id}/void/sending`)).status()).toBe(404);
  for (const role of ["warehouse", "accountant"] as const) {
    expect((await statuses(await newClient(tenantId, role))).slice(0, 2), role).toEqual([403, 403]);
  }
  expect(await statuses(await newClient(newTenantId(), "owner"))).toEqual([404, 404, 404]);
  expect(await statuses(owner, UNKNOWN)).toEqual([404, 404, 404]);
  expect((await read(owner, id)).void).toBeNull();

  // A seller sees how it goes, in their branches.
  await created(ask(owner, id));
  const seller = await newBranchClient(tenantId, [main.id], "sales");
  expect(await statuses(seller)).toEqual([403, 403, 200]);
  const elsewhere = await newBranchClient(tenantId, [north.id], "sales");
  expect((await elsewhere.get(`${PATH}/${id}/void/sending`)).status()).toBe(404);
});

test("invalid data", async ({ newClient }) => {
  const { owner, accepted } = await setUp(newClient);
  const id = await accepted();
  for (const data of [
    {},
    { reason: VOID.reason },
    { ...VOID, goodsLeft: undefined },
    { ...VOID, notDelivered: false },
    { ...VOID, reason: "no" },
    { ...VOID, reason: "x".repeat(101) },
    { ...VOID, other: 1 },
  ]) {
    expect((await ask(owner, id, data)).status(), JSON.stringify(data)).toBe(400);
  }
  expect((await ask(owner, "x")).status()).toBe(400);
  expect((await owner.post(`${PATH}/${id}/void`, { data: VOID })).status()).toBe(400);
  expect((await read(owner, id)).void).toBeNull();
});

test("once: repeated and simultaneous requests", async ({ newClient }) => {
  const { owner, accepted } = await setUp(newClient);
  const id = await accepted();
  const key = randomUUID();
  const first = await ask(owner, id, VOID, key);
  const again = await ask(owner, id, VOID, key);
  expect([again.status(), await again.json()]).toEqual([201, await first.json()]);
  const other = await accepted();
  const statuses = (await Promise.all([1, 2, 3].map(() => ask(owner, other)))).map((response) => response.status());
  expect(statuses.sort()).toEqual([201, 409, 409]);
});

test("the owner closes one by hand, and only the owner", async ({ request, newClient }) => {
  const { tenantId, owner, accepted } = await setUp(newClient);
  const id = await accepted();
  const close = (client: APIRequestContext, data: object, document = id) =>
    client.post(`${PATH}/${document}/void/close`, { data });
  const reason = "SUNAT la muestra anulada";
  const done = { as: "done", reason, checkedInSunat: true };
  expect(await errorOf(await close(owner, done))).toEqual([404, "Este comprobante no tiene una anulación."]);
  await created(ask(owner, id, { ...VOID, reason: "Error [sunat:invalid]" }));
  await expect.poll(async () => (await read(owner, id)).void.status, { timeout: 20_000 }).toBe("needs_fix");

  for (const role of ["accountant", "sales", "warehouse"] as const) {
    expect((await close(await newClient(tenantId, role), done)).status(), role).toBe(403);
  }
  expect((await close(request, done)).status()).toBe(401);
  expect((await close(await newClient(newTenantId(), "owner"), done)).status()).toBe(404);
  for (const wrong of [
    {},
    { as: "done" },
    { ...done, reason: "corto" },
    { ...done, as: "refused" },
    { ...done, x: 1 },
  ]) {
    expect((await close(owner, wrong)).status(), JSON.stringify(wrong)).toBe(400);
  }
  expect((await close(owner, done, "x")).status()).toBe(400);
  expect((await close(owner, done, UNKNOWN)).status()).toBe(404);
  expect(await errorOf(await close(owner, { as: "done", reason }))).toEqual([
    409,
    "Antes busca el comprobante en el portal de SUNAT y mira si está anulado.",
  ]);
  expect(await read(owner, id)).toMatchObject({ status: "accepted", void: { status: "needs_fix" } });

  const both = await Promise.all([close(owner, done), close(owner, done)]);
  expect(both.map((response) => response.status()).sort()).toEqual([200, 409]);
  expect(await read(owner, id)).toMatchObject({
    status: "voided",
    void: { status: "done" },
    payment: { credited: "30.00", balance: "0.00" },
  });

  const other = await accepted();
  await created(ask(owner, other, { ...VOID, reason: "Error [sunat:invalid]" }));
  await expect.poll(async () => (await read(owner, other)).void.status, { timeout: 20_000 }).toBe("needs_fix");
  const { sending } = await (await close(owner, { as: "late", reason: "Ya no la vamos a anular" }, other)).json();
  expect(sending).toMatchObject({ status: "late", nextTryAt: null });
  await created(send(owner, `sales-documents/${other}/credit-notes`, NOTE));
});
