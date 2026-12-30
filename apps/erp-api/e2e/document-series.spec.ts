import { randomUUID } from "node:crypto";
import { type APIRequestContext, createCompany, createTwoBranches, errorOf, expect, test } from "./helpers";

const PATH = "/api/v1/document-series";

interface Series {
  id: string;
  series: string;
  type: string;
}

const list = async (client: APIRequestContext, query = ""): Promise<Series[]> =>
  (await (await client.get(`${PATH}?${query}`)).json()).series;

async function find(client: APIRequestContext, code: string): Promise<Series> {
  const found = (await list(client, "includeInactive=true")).find(({ series }) => series === code);
  if (!found) throw new Error(`no ${code}`);
  return found;
}

test("a branch changes the series of a document", async ({ newClient }) => {
  const { owner, main, north } = await createTwoBranches(newClient);
  const northBefore = await list(owner, `branchId=${north.id}`);
  const data = { branchId: main.id, type: "factura", series: "f010", nextNumber: 250 };
  const active = "La sucursal ya tiene una serie activa de facturas. Desactívala primero.";
  expect(await errorOf(await owner.post(PATH, { data }))).toEqual([409, active]);

  const old = await find(owner, "F001");
  expect((await owner.patch(`${PATH}/${old.id}`, { data: { active: false } })).status()).toBe(200);
  const created = await owner.post(PATH, { data });
  expect(created.status()).toBe(201);
  const { series } = await created.json();
  expect(series).toEqual({ id: expect.any(String), ...data, series: "F010", lastNumber: null, active: true });
  expect(await errorOf(await owner.patch(`${PATH}/${old.id}`, { data: { active: true } }))).toEqual([409, active]);

  const codes = async (query: string) => (await list(owner, `branchId=${main.id}${query}`)).map((row) => row.series);
  expect(await codes("")).toEqual(["B001", "BC01", "F010", "FC01", "T001"]);
  expect(await codes("&includeInactive=true")).toEqual(["B001", "BC01", "F001", "F010", "FC01", "T001"]);
  expect(await list(owner, `branchId=${north.id}`)).toEqual(northBefore);
});

test("the next number of an unused series can be corrected", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const { id } = await find(owner, "B001");
  for (const nextNumber of [500, 20, 99_999_999]) {
    const response = await owner.patch(`${PATH}/${id}`, { data: { nextNumber } });
    expect((await response.json()).series).toMatchObject({ nextNumber, lastNumber: null });
  }
});

test("follows the SUNAT format of each type", async ({ newClient }) => {
  const { owner, main } = await createTwoBranches(newClient);
  for (const { id } of await list(owner, `branchId=${main.id}`)) {
    expect((await owner.delete(`${PATH}/${id}`)).status()).toBe(200);
  }
  const post = (type: string, series: string, rest = {}) =>
    owner.post(PATH, { data: { branchId: main.id, type, series, ...rest } });
  const wrong = [
    ["factura", "B010"],
    ["factura", "T010"],
    ["factura", "E001"],
    ["factura", "F01"],
    ["factura", "F0010"],
    ["factura", "F0-1"],
    ["factura", "FÑ01"],
    ["boleta", "F010"],
    ["factura_credit_note", "B010"],
    ["boleta_credit_note", "F010"],
    ["despatch_guide", "F010"],
  ] as const;
  for (const [type, series] of wrong) {
    expect(await errorOf(await post(type, series))).toEqual([400, 'Dato inválido en "series".']);
  }
  expect((await post("debit_note", "F010")).status()).toBe(400);
  for (const nextNumber of [0, -1, 1.5, 100_000_000, "1"]) {
    expect((await post("factura", "F010", { nextNumber })).status()).toBe(400);
  }
  const right = [
    ["factura", "F010"],
    ["boleta", "BA1Z"],
    ["factura_credit_note", "FN01"],
    ["boleta_credit_note", "BN01"],
    ["despatch_guide", "T010"],
  ] as const;
  for (const [type, series] of right) expect((await post(type, series)).status()).toBe(201);
  const { id } = await find(owner, "F010");
  for (const data of [{}, { nextNumber: 0 }, { active: "no" }]) {
    expect((await owner.patch(`${PATH}/${id}`, { data })).status()).toBe(400);
  }
  expect((await owner.delete(`${PATH}/x`)).status()).toBe(400);
});

test("two branches never share a series", async ({ newClient }) => {
  const { owner, main, north } = await createTwoBranches(newClient);
  const used = [409, "Tu empresa ya usa esa serie."];
  const f002 = await find(owner, "F002");
  expect((await owner.patch(`${PATH}/${f002.id}`, { data: { active: false } })).status()).toBe(200);
  const post = (branchId: string, series: string, type = "factura") =>
    owner.post(PATH, { data: { branchId, type, series } });
  expect(await errorOf(await post(north.id, "F001"))).toEqual(used);
  // Nor two types of document, nor a series that is inactive.
  expect((await owner.delete(`${PATH}/${(await find(owner, "FC01")).id}`)).status()).toBe(200);
  expect(await errorOf(await post(main.id, "F002", "factura_credit_note"))).toEqual(used);

  const f001 = await find(owner, "F001");
  expect((await owner.delete(`${PATH}/${f001.id}`)).status()).toBe(200);
  const statuses = await Promise.all([main, north].map(async ({ id }) => (await post(id, "F050")).status()));
  expect(statuses.sort()).toEqual([201, 409]);

  // Another company has its own.
  const other = await createCompany(newClient);
  expect((await find(other.owner, "F001")).id).not.toBe(f001.id);
});

test("an unused series is deleted, and can be created again in another branch", async ({ newClient }) => {
  const { owner, north } = await createTwoBranches(newClient);
  const f001 = await find(owner, "F001");
  const f002 = await find(owner, "F002");
  expect((await owner.patch(`${PATH}/${f001.id}`, { data: { nextNumber: 500 } })).status()).toBe(200);
  for (const { id } of [f001, f002]) expect((await owner.delete(`${PATH}/${id}`)).status()).toBe(200);
  expect((await owner.delete(`${PATH}/${f001.id}`)).status()).toBe(404);
  expect((await owner.patch(`${PATH}/${f001.id}`, { data: { nextNumber: 2 } })).status()).toBe(404);
  const created = await owner.post(PATH, { data: { branchId: north.id, type: "factura", series: "F001" } });
  expect(created.status()).toBe(201);
  expect((await created.json()).series).toMatchObject({ branchId: north.id, series: "F001", nextNumber: 500 });
  const log = await (await owner.get(`/api/v1/audit-log?entity=document_series&entityId=${f001.id}`)).json();
  expect(log.entries.map((entry: { action: string }) => entry.action)).toEqual([
    "document_series.restored",
    "document_series.deleted",
    "document_series.updated",
    "document_series.created",
  ]);
});

test("only the owner of the tenant writes; every role reads", async ({ newClient }) => {
  const { owner, tenantId, main, north } = await createTwoBranches(newClient);
  const all = await list(owner);
  const url = `${PATH}/${(await find(owner, "F001")).id}`;
  const data = { branchId: main.id, type: "factura", series: "F010" };
  for (const role of ["sales", "warehouse", "accountant"] as const) {
    const client = await newClient(tenantId, role);
    expect((await client.post(PATH, { data })).status()).toBe(403);
    expect((await client.patch(url, { data: { nextNumber: 5 } })).status()).toBe(403);
    expect((await client.delete(url)).status()).toBe(403);
    expect(await list(client)).toEqual(all);
  }
  const other = await createCompany(newClient);
  expect((await other.owner.post(PATH, { data })).status()).toBe(404);
  expect((await other.owner.patch(url, { data: { nextNumber: 5 } })).status()).toBe(404);
  expect((await other.owner.delete(url)).status()).toBe(404);
  expect(await list(other.owner, `branchId=${main.id}`)).toEqual([]);
  expect(await list(owner)).toEqual(all);

  expect((await owner.patch(`/api/v1/branches/${north.id}`, { data: { active: false } })).status()).toBe(200);
  const inactive = await owner.post(PATH, { data: { ...data, branchId: north.id } });
  expect(await errorOf(inactive)).toEqual([409, 'La sucursal "Norte" está desactivada.']);
  expect(await list(owner)).toHaveLength(5);
});

test("a repeated request creates one series", async ({ newClient }) => {
  const { owner, main } = await createTwoBranches(newClient);
  await owner.delete(`${PATH}/${(await find(owner, "F001")).id}`);
  const data = { branchId: main.id, type: "factura", series: "F010" };
  const request = { headers: { "Idempotency-Key": randomUUID() }, data };
  const [first, second] = [await owner.post(PATH, request), await owner.post(PATH, request)];
  expect([first.status(), second.status()]).toEqual([201, 201]);
  expect(await second.text()).toBe(await first.text());
});
