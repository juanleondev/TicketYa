import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { createCompany, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/exchange-rates";
const RATE = { buy: "3.446", sell: "3.453" };
/** A Saturday. The tests leave the days after it without a rate. */
const SATURDAY = "2026-03-14";

async function save(client: APIRequestContext, date: string, data: object = RATE) {
  const response = await client.put(`${PATH}/${date}`, { data });
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).rate;
}
const read = async (client: APIRequestContext, date: string) => (await client.get(`${PATH}/${date}`)).json();
const audit = async (owner: APIRequestContext) =>
  (await (await owner.get("/api/v1/audit-log?entity=exchange_rate")).json()).entries;

test("the accountant types a rate and corrects it, and both leave a trace", async ({ newClient }) => {
  const { tenantId, owner } = await createCompany(newClient);
  const accountant = await newClient(tenantId, "accountant");
  const rate = await save(accountant, SATURDAY, { buy: "3.4", sell: "3.453" });
  expect(rate).toEqual({
    date: SATURDAY,
    buy: "3.400",
    sell: "3.453",
    source: "manual",
    enteredBy: "user-accountant",
  });
  expect(await read(owner, SATURDAY)).toEqual({ rate, notice: null });
  expect(await save(owner, SATURDAY)).toEqual({ ...rate, ...RATE, enteredBy: "user-owner" });
  expect(await audit(owner)).toMatchObject([
    { userId: "user-owner", action: "exchange_rate.updated", before: { buy: "3.400" }, after: { buy: "3.446" } },
    { userId: "user-accountant", action: "exchange_rate.created", after: { buy: "3.400" } },
  ]);
});

test("replaces only the rate that the user saw", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const put = async (data: object) => {
    const response = await owner.put(`${PATH}/${SATURDAY}`, { data });
    return { status: response.status(), body: await response.json() };
  };
  const NEW = { buy: "3.5", sell: "3.6" };
  // They saw one that is no longer there: nothing is written.
  expect(await put({ ...NEW, replaces: RATE })).toEqual({
    status: 409,
    body: { error: "Alguien eliminó el tipo de cambio del 14/03/2026. Revisa y guarda otra vez." },
  });
  expect((await owner.get(`${PATH}/${SATURDAY}`)).status()).toBe(404);
  expect((await put({ ...RATE, replaces: null })).status).toBe(200);
  for (const replaces of [null, { buy: "3.446", sell: "3.454" }]) {
    expect(await put({ ...NEW, replaces })).toEqual({
      status: 409,
      body: {
        error: "El 14/03/2026 ya tiene otro tipo de cambio: compra 3.446, venta 3.453. Revisa y guarda otra vez.",
      },
    });
  }
  // Again, after losing the answer: it is what they wanted.
  expect((await put({ ...RATE, replaces: null })).status).toBe(200);
  expect(await put({ ...NEW, replaces: RATE })).toMatchObject({ status: 200, body: { rate: { sell: "3.600" } } });
});

test("a day without a rate uses the last one published and says so", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const rate = await save(owner, SATURDAY);
  await save(owner, "2026-03-17", { buy: "3.5", sell: "3.6" });
  for (const [date, shown] of [
    ["2026-03-15", "15/03/2026"],
    ["2026-03-16", "16/03/2026"],
  ] as const) {
    const notice = `No tenemos el tipo de cambio del ${shown}. Se usa el último, del 14/03/2026.`;
    expect(await read(owner, date)).toEqual({ rate, notice });
  }
  expect(await read(owner, "2026-03-17")).toMatchObject({ rate: { sell: "3.600" }, notice: null });
});

test("no rate: before the first one, too long after the last one, and in the future", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  await save(owner, SATURDAY);
  expect((await owner.get(`${PATH}/2026-03-21`)).status()).toBe(200);
  for (const [date, shown] of [
    ["2026-03-13", "13/03/2026"],
    ["2026-03-22", "22/03/2026"],
  ]) {
    const response = await owner.get(`${PATH}/${date}`);
    expect(response.status()).toBe(404);
    expect(await response.json()).toEqual({
      error: `Falta el tipo de cambio del ${shown}. El dueño o el contador debe registrarlo.`,
    });
  }
});

test("a future day has no rate, and the message does not ask to type it", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const response = await owner.get(`${PATH}/2999-01-01`);
  expect(response.status()).toBe(404);
  expect(await response.json()).toEqual({
    error: "El 01/01/2999 es una fecha futura: todavía no tiene tipo de cambio.",
  });
});

test("rejects invalid data", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const bad: [string, object, string][] = [
    [SATURDAY, { buy: "0", sell: "3" }, 'Dato inválido en "buy".'],
    [SATURDAY, { buy: "3,446", sell: "3,453" }, 'Dato inválido en "buy".'],
    [SATURDAY, { buy: "", sell: "3.4" }, 'Dato inválido en "buy".'],
    [SATURDAY, { buy: "3.446", sell: "34.53" }, 'Dato inválido en "sell".'],
    [SATURDAY, { buy: "3.5", sell: "3.4" }, 'Dato inválido en "sell".'],
    [SATURDAY, { buy: "3.4461", sell: "3.5" }, 'Dato inválido en "buy".'],
    [SATURDAY, { buy: "345", sell: "346" }, 'Dato inválido en "buy".'],
    [SATURDAY, { buy: 3.4, sell: "3.5" }, 'Dato inválido en "buy".'],
    [SATURDAY, { buy: "3.4" }, 'Dato inválido en "sell".'],
    ["2026-02-30", RATE, 'Dato inválido en "date".'],
    ["x", RATE, 'Dato inválido en "date".'],
    ["2999-01-01", RATE, "No puedes registrar el tipo de cambio de un día futuro."],
  ];
  for (const [date, data, error] of bad) {
    const response = await owner.put(`${PATH}/${date}`, { data });
    expect([response.status(), await response.json()], JSON.stringify([date, data])).toEqual([400, { error }]);
  }
  for (const path of ["/x", "?from=x", "?pageSize=1000"]) {
    expect((await owner.get(`${PATH}${path}`)).status()).toBe(400);
  }
  expect((await (await owner.get(PATH)).json()).total).toBe(0);
});

test("lists by dates, newest first", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  for (const date of ["2026-03-12", "2026-03-14", "2026-03-13"]) await save(owner, date);
  const list = async (query: string) => {
    const body = await (await owner.get(`${PATH}?${query}`)).json();
    return [body.total, ...body.rates.map((rate: { date: string }) => rate.date)];
  };
  expect(await list("")).toEqual([3, "2026-03-14", "2026-03-13", "2026-03-12"]);
  expect(await list("from=2026-03-13&to=2026-03-13")).toEqual([1, "2026-03-13"]);
  expect(await list("page=2&pageSize=2")).toEqual([3, "2026-03-12"]);
});

test("a deleted rate is no longer used, and the day can be typed again", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  await save(owner, SATURDAY);
  expect(await (await owner.delete(`${PATH}/${SATURDAY}`)).json()).toEqual({ ok: true });
  expect((await owner.get(`${PATH}/${SATURDAY}`)).status()).toBe(404);
  expect((await (await owner.get(PATH)).json()).total).toBe(0);
  const again = await owner.delete(`${PATH}/${SATURDAY}`);
  expect([again.status(), await again.json()]).toEqual([404, { error: "No hay tipo de cambio del 14/03/2026." }]);
  await save(owner, SATURDAY);
  const actions = (await audit(owner)).map((entry: { action: string }) => entry.action);
  expect(actions).toEqual(["exchange_rate.created", "exchange_rate.deleted", "exchange_rate.created"]);
});

test("everyone reads; only the owner and the accountant write", async ({ newClient }) => {
  const { tenantId, owner } = await createCompany(newClient);
  const rate = await save(owner, SATURDAY);
  for (const role of ["sales", "warehouse"] as const) {
    const client = await newClient(tenantId, role);
    expect(await read(client, SATURDAY)).toEqual({ rate, notice: null });
    expect((await client.put(`${PATH}/${SATURDAY}`, { data: RATE })).status()).toBe(403);
    expect((await client.delete(`${PATH}/${SATURDAY}`)).status()).toBe(403);
  }
});

test("another tenant neither sees nor changes it", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const rate = await save(owner, SATURDAY);
  const stranger = (await createCompany(newClient)).owner;
  expect((await stranger.get(`${PATH}/${SATURDAY}`)).status()).toBe(404);
  expect((await stranger.delete(`${PATH}/${SATURDAY}`)).status()).toBe(404);
  expect((await (await stranger.get(PATH)).json()).total).toBe(0);
  await save(stranger, SATURDAY, { buy: "9", sell: "9" });
  expect(await read(owner, SATURDAY)).toEqual({ rate, notice: null });
});

test("needs a session and a company", async ({ request, newClient }) => {
  for (const response of [
    await request.get(PATH),
    await request.get(`${PATH}/${SATURDAY}`),
    await request.put(`${PATH}/${SATURDAY}`, { data: RATE }),
    await request.delete(`${PATH}/${SATURDAY}`),
  ]) {
    expect(response.status()).toBe(401);
  }
  const owner = await newClient(newTenantId(), "owner");
  expect((await owner.put(`${PATH}/${SATURDAY}`, { data: RATE })).status()).toBe(409);
});

test("people who type it at the same time leave one rate, and a repeated request writes once", async ({
  newClient,
}) => {
  const { owner } = await createCompany(newClient);
  const sells = ["3.500", "3.501", "3.502", "3.503", "3.504"];
  await Promise.all(sells.map((sell) => save(owner, SATURDAY, { buy: "3.4", sell })));
  expect((await (await owner.get(PATH)).json()).total).toBe(1);
  // Each correction started from what the previous one left.
  const entries = (await audit(owner)).reverse();
  expect(entries).toHaveLength(5);
  for (let i = 1; i < 5; i++) expect(entries[i].before.sell).toBe(entries[i - 1].after.sell);

  const headers = { "Idempotency-Key": randomUUID() };
  for (let i = 0; i < 2; i++) await owner.put(`${PATH}/2026-03-13`, { headers, data: RATE });
  expect(await audit(owner)).toHaveLength(6);
});
