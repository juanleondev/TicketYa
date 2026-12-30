import { randomUUID } from "node:crypto";
import { createCompany, createTwoBranches, errorOf, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/branches";
const NORTH = { name: "Norte", establishmentCode: "0001" };

test("the owner adds, reads and edits a branch", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const full = { ...NORTH, address: "Jr. Lima 1", ubigeo: "150102", phone: "999 888 777", storeId: "store-1" };
  const created = await owner.post(PATH, { data: full });
  expect(created.status()).toBe(201);
  const { branch } = await created.json();
  expect(branch).toEqual({ id: expect.any(String), ...full, active: true });

  const changes = { name: "Sur", phone: null };
  const updated = await owner.patch(`${PATH}/${branch.id}`, { data: changes });
  expect(updated.status()).toBe(200);
  expect(await updated.json()).toEqual({ branch: { ...branch, ...changes } });
  expect(await (await owner.get(`${PATH}/${branch.id}`)).json()).toEqual({ branch: { ...branch, ...changes } });
});

test("adding a second branch changes nothing in the first", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const read = async () => ({
    branches: (await (await owner.get(PATH)).json()).branches,
    warehouses: (await (await owner.get("/api/v1/warehouses")).json()).warehouses,
    series: (await (await owner.get("/api/v1/document-series")).json()).series,
  });
  const before = await read();
  const { branch } = await (await owner.post(PATH, { data: NORTH })).json();
  const after = await read();
  expect(after.branches).toEqual([...before.branches, branch]);
  expect(after.warehouses.slice(0, 1)).toEqual(before.warehouses);
  expect(after.warehouses.slice(1)).toMatchObject([{ branchId: branch.id, isDefault: true, active: true }]);
  expect(after.series.slice(0, 5)).toEqual(before.series);
  const codes = after.series.slice(5).map((row: { series: string }) => row.series);
  expect(codes).toEqual(["B002", "BC02", "F002", "FC02", "T002"]);
});

test("rejects invalid data", async ({ newClient }) => {
  const { owner, main } = await createTwoBranches(newClient);
  const bad = [
    { name: " " },
    { establishmentCode: "1" },
    { establishmentCode: null },
    { ubigeo: "15010" },
    { ubigeo: "260101" },
    { address: "x".repeat(301) },
    { storeId: "" },
  ];
  for (const change of bad) {
    const error = `Dato inválido en "${Object.keys(change)[0]}".`;
    const data = { name: "Sur", establishmentCode: "0002", ...change };
    expect(await errorOf(await owner.post(PATH, { data }))).toEqual([400, error]);
    expect(await errorOf(await owner.patch(`${PATH}/${main.id}`, { data: change }))).toEqual([400, error]);
  }
  expect((await owner.patch(`${PATH}/${main.id}`, { data: {} })).status()).toBe(400);
  expect((await owner.patch(`${PATH}/x`, { data: { name: "A" } })).status()).toBe(400);
  expect((await owner.get(`${PATH}/x`)).status()).toBe(400);
  expect((await owner.get(`${PATH}?includeInactive=1`)).status()).toBe(400);
});

test("only the owner writes; every role reads", async ({ newClient }) => {
  const { tenantId, main, north } = await createTwoBranches(newClient);
  for (const role of ["sales", "warehouse", "accountant"] as const) {
    const client = await newClient(tenantId, role);
    expect((await client.post(PATH, { data: NORTH })).status()).toBe(403);
    expect((await client.patch(`${PATH}/${main.id}`, { data: { name: "X" } })).status()).toBe(403);
    expect(await (await client.get(PATH)).json()).toEqual({ branches: [main, north] });
    expect(await (await client.get(`${PATH}/${main.id}`)).json()).toEqual({ branch: main });
  }
});

test("another tenant neither sees nor changes it", async ({ newClient }) => {
  const { owner, main } = await createTwoBranches(newClient);
  const other = await createCompany(newClient);
  const notFound = [404, "Sucursal no encontrada."];
  for (const id of [main.id, randomUUID()]) {
    expect(await errorOf(await other.owner.get(`${PATH}/${id}`))).toEqual(notFound);
    expect(await errorOf(await other.owner.patch(`${PATH}/${id}`, { data: { name: "X" } }))).toEqual(notFound);
    expect(await errorOf(await other.owner.patch(`${PATH}/${id}`, { data: { active: false } }))).toEqual(notFound);
  }
  expect((await (await other.owner.get(PATH)).json()).branches).toHaveLength(1);
  expect(await (await owner.get(`${PATH}/${main.id}`)).json()).toEqual({ branch: main });
});

test("a tenant without a company cannot add branches", async ({ newClient }) => {
  const owner = await newClient(newTenantId(), "owner");
  expect(await (await owner.get(PATH)).json()).toEqual({ branches: [] });
  expect((await owner.post(PATH, { data: NORTH })).status()).toBe(409);
});

test("name, establishment code and TicketYa store belong to one branch", async ({ newClient }) => {
  const { owner, main, north } = await createTwoBranches(newClient);
  expect((await owner.patch(`${PATH}/${main.id}`, { data: { storeId: "store-1" } })).status()).toBe(200);
  const cases = [
    { change: { name: "SUCURSAL PRINCIPAL" }, error: "Ya tienes una sucursal con ese nombre." },
    { change: { establishmentCode: "0000" }, error: "Otra sucursal ya usa ese código de establecimiento." },
    { change: { storeId: "store-1" }, error: "Esa tienda de TicketYa ya está enlazada a otra sucursal." },
  ];
  for (const { change, error } of cases) {
    expect(await errorOf(await owner.patch(`${PATH}/${north.id}`, { data: change }))).toEqual([409, error]);
    const data = { name: "Sur", establishmentCode: "0002", ...change };
    expect(await errorOf(await owner.post(PATH, { data }))).toEqual([409, error]);
  }
  expect((await (await owner.get("/api/v1/warehouses")).json()).warehouses).toHaveLength(2);

  // Another company can have the same ones, and a store can move once it is free.
  const other = await createTwoBranches(newClient);
  expect((await other.owner.patch(`${PATH}/${other.main.id}`, { data: { storeId: "store-1" } })).status()).toBe(200);
  expect((await owner.patch(`${PATH}/${main.id}`, { data: { storeId: null } })).status()).toBe(200);
  expect((await owner.patch(`${PATH}/${north.id}`, { data: { storeId: "store-1" } })).status()).toBe(200);
});

test("deactivates and reactivates, and always leaves one active", async ({ newClient }) => {
  const { owner, main, north } = await createTwoBranches(newClient);
  const setActive = (id: string, active: boolean) => owner.patch(`${PATH}/${id}`, { data: { active } });
  expect((await setActive(north.id, false)).status()).toBe(200);
  expect((await setActive(north.id, false)).status()).toBe(200);
  expect(await (await owner.get(PATH)).json()).toEqual({ branches: [main] });
  const all = await (await owner.get(`${PATH}?includeInactive=true`)).json();
  expect(all).toEqual({ branches: [main, { ...north, active: false }] });
  expect((await (await owner.get("/api/v1/warehouses")).json()).warehouses).toHaveLength(1);
  expect((await (await owner.get("/api/v1/warehouses?includeInactive=true")).json()).warehouses).toHaveLength(2);

  const last = "Es tu única sucursal activa. Agrega o reactiva otra antes de desactivarla.";
  expect(await errorOf(await setActive(main.id, false))).toEqual([409, last]);
  expect((await setActive(north.id, true)).status()).toBe(200);
  expect(await (await owner.get(PATH)).json()).toEqual({ branches: [main, north] });
});

test("two requests cannot deactivate the last two branches", async ({ newClient }) => {
  const { owner, main, north } = await createTwoBranches(newClient);
  const statuses = await Promise.all(
    [main, north].map(async ({ id }) => (await owner.patch(`${PATH}/${id}`, { data: { active: false } })).status()),
  );
  expect(statuses.sort()).toEqual([200, 409]);
  expect((await (await owner.get(PATH)).json()).branches).toHaveLength(1);
});

test("branches created at the same time get different series", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const statuses = await Promise.all(
    [1, 2, 3, 4].map(async (n) =>
      (await owner.post(PATH, { data: { name: `S${n}`, establishmentCode: `000${n}` } })).status(),
    ),
  );
  expect(statuses).toEqual([201, 201, 201, 201]);
  const { series } = await (await owner.get("/api/v1/document-series")).json();
  expect(new Set(series.map((row: { series: string }) => row.series)).size).toBe(25);
});

test("a repeated request creates one branch", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const headers = { "Idempotency-Key": randomUUID() };
  const responses = await Promise.all(Array.from({ length: 5 }, () => owner.post(PATH, { headers, data: NORTH })));
  expect(responses.map((response) => response.status())).toEqual([201, 201, 201, 201, 201]);
  expect(new Set(await Promise.all(responses.map((response) => response.text()))).size).toBe(1);
  // Without a key, the names stop the second one.
  expect((await owner.post(PATH, { data: NORTH })).status()).toBe(409);
  expect((await (await owner.get(PATH)).json()).branches).toHaveLength(2);
});
