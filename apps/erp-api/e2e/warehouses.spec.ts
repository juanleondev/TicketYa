import { randomUUID } from "node:crypto";
import { createCompany, createTwoBranches, errorOf, expect, test } from "./helpers";

const PATH = "/api/v1/warehouses";
const INACTIVE = "Un almacén desactivado no puede ser el principal.";
const NOT_DEFAULT = "Es el almacén principal de la sucursal. Elige otro como principal primero.";

test("the owner adds, renames and lists warehouses by branch", async ({ newClient }) => {
  const { owner, main, north } = await createTwoBranches(newClient);
  const created = await owner.post(PATH, { data: { branchId: north.id, name: " Patio " } });
  expect(created.status()).toBe(201);
  const { warehouse } = await created.json();
  expect(warehouse).toEqual({
    id: expect.any(String),
    branchId: north.id,
    name: "Patio",
    isDefault: false,
    active: true,
  });
  const renamed = await owner.patch(`${PATH}/${warehouse.id}`, { data: { name: "Depósito" } });
  expect(await renamed.json()).toEqual({ warehouse: { ...warehouse, name: "Depósito" } });

  const names = async (query: string) =>
    (await (await owner.get(`${PATH}?${query}`)).json()).warehouses.map((row: { name: string }) => row.name);
  expect(await names(`branchId=${north.id}`)).toEqual(["Almacén principal", "Depósito"]);
  expect(await names(`branchId=${main.id}`)).toEqual(["Almacén principal"]);
  expect(await names(`branchId=${randomUUID()}`)).toEqual([]);
  expect(await names("")).toHaveLength(3);
});

test("a branch always has one active default warehouse", async ({ newClient }) => {
  const { owner, main, north } = await createTwoBranches(newClient);
  const list = async (branchId: string) =>
    (await (await owner.get(`${PATH}?branchId=${branchId}&includeInactive=true`)).json()).warehouses;
  const [first] = await list(north.id);
  const patch = (id: string, data: object) => owner.patch(`${PATH}/${id}`, { data });
  const { warehouse: second } = await (await owner.post(PATH, { data: { branchId: north.id, name: "Patio" } })).json();
  const mainBefore = await list(main.id);

  expect(await errorOf(await patch(first.id, { active: false }))).toEqual([409, NOT_DEFAULT]);
  expect((await patch(first.id, { isDefault: false })).status()).toBe(400);
  expect(await errorOf(await patch(second.id, { isDefault: true, active: false }))).toEqual([409, INACTIVE]);
  expect((await patch(second.id, { active: false })).status()).toBe(200);
  expect(await errorOf(await patch(second.id, { isDefault: true }))).toEqual([409, INACTIVE]);
  expect((await patch(second.id, { active: true, isDefault: true })).status()).toBe(200);
  expect(await list(north.id)).toEqual([
    { ...second, isDefault: true },
    { ...first, isDefault: false },
  ]);
  expect((await patch(first.id, { active: false })).status()).toBe(200);
  expect(await list(main.id)).toEqual(mainBefore);

  // Both changes are in the audit log.
  const log = await (await owner.get(`/api/v1/audit-log?entity=warehouse&entityId=${first.id}`)).json();
  expect(log.entries[1]).toMatchObject({ before: { isDefault: true }, after: { isDefault: false } });
});

test("choosing the default from several places at once leaves one", async ({ newClient }) => {
  const { owner, main } = await createTwoBranches(newClient);
  const ids: string[] = [];
  for (const name of ["A", "B", "C", "D"]) {
    ids.push((await (await owner.post(PATH, { data: { branchId: main.id, name } })).json()).warehouse.id);
  }
  const responses = await Promise.all(ids.map((id) => owner.patch(`${PATH}/${id}`, { data: { isDefault: true } })));
  expect(responses.map((response) => response.status())).toEqual([200, 200, 200, 200]);
  const { warehouses } = await (await owner.get(`${PATH}?branchId=${main.id}`)).json();
  expect(warehouses.filter((row: { isDefault: boolean }) => row.isDefault)).toHaveLength(1);
});

test("rejects invalid data and repeated names", async ({ newClient }) => {
  const { owner, main, north } = await createTwoBranches(newClient);
  for (const data of [{ name: "A" }, { branchId: "x", name: "A" }, { branchId: main.id, name: "" }]) {
    expect((await owner.post(PATH, { data })).status()).toBe(400);
  }
  expect((await owner.get(`${PATH}?branchId=x`)).status()).toBe(400);
  expect((await owner.patch(`${PATH}/x`, { data: { name: "A" } })).status()).toBe(400);
  expect((await owner.patch(`${PATH}/${randomUUID()}`, { data: {} })).status()).toBe(400);

  const add = (branchId: string, name: string) => owner.post(PATH, { data: { branchId, name } });
  expect((await add(main.id, "Patio")).status()).toBe(201);
  const repeated = [409, "Esta sucursal ya tiene un almacén con ese nombre."];
  expect(await errorOf(await add(main.id, "PATIO"))).toEqual(repeated);
  const { warehouse } = await (await add(north.id, "Patio")).json();
  expect(await errorOf(await owner.patch(`${PATH}/${warehouse.id}`, { data: { name: "almacén PRINCIPAL" } }))).toEqual(
    repeated,
  );
});

test("an inactive branch gets no new warehouses", async ({ newClient }) => {
  const { owner, north } = await createTwoBranches(newClient);
  expect((await owner.patch(`/api/v1/branches/${north.id}`, { data: { active: false } })).status()).toBe(200);
  const response = await owner.post(PATH, { data: { branchId: north.id, name: "Patio" } });
  expect(await errorOf(response)).toEqual([409, 'La sucursal "Norte" está desactivada.']);
});

test("only the owner of the tenant writes; every role reads", async ({ newClient }) => {
  const { owner, tenantId, main } = await createTwoBranches(newClient);
  const { warehouses } = await (await owner.get(PATH)).json();
  const url = `${PATH}/${warehouses[0].id}`;
  for (const role of ["sales", "warehouse", "accountant"] as const) {
    const client = await newClient(tenantId, role);
    expect((await client.post(PATH, { data: { branchId: main.id, name: "A" } })).status()).toBe(403);
    expect((await client.patch(url, { data: { name: "A" } })).status()).toBe(403);
    expect(await (await client.get(PATH)).json()).toEqual({ warehouses });
  }
  const other = await createCompany(newClient);
  expect((await other.owner.post(PATH, { data: { branchId: main.id, name: "A" } })).status()).toBe(404);
  expect((await other.owner.patch(url, { data: { name: "A" } })).status()).toBe(404);
  expect((await (await other.owner.get(`${PATH}?branchId=${main.id}`)).json()).warehouses).toEqual([]);
  expect(await (await owner.get(PATH)).json()).toEqual({ warehouses });
});

test("a repeated request creates one warehouse", async ({ newClient }) => {
  const { owner, main } = await createTwoBranches(newClient);
  const request = { headers: { "Idempotency-Key": randomUUID() }, data: { branchId: main.id, name: "Patio" } };
  const [first, second] = [await owner.post(PATH, request), await owner.post(PATH, request)];
  expect(second.status()).toBe(201);
  expect(await second.text()).toBe(await first.text());
  expect((await (await owner.get(`${PATH}?branchId=${main.id}`)).json()).warehouses).toHaveLength(2);
});
