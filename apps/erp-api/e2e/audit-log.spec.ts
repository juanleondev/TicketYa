import { randomUUID } from "node:crypto";
import { toLimaDateString } from "@ticketya/shared";
import { createCompany, expect, test } from "./helpers";

const PATH = "/api/v1/audit-log";

test("says who changed what, with the values before and after", async ({ newClient }) => {
  const { owner, company } = await createCompany(newClient);
  await owner.patch("/api/v1/company", { data: { ruc: "20999999992" } });
  const body = await (await owner.get(`${PATH}?entity=company`)).json();
  expect(body).toMatchObject({ page: 1, pageSize: 50, total: 2 });
  expect(body.entries).toMatchObject([
    {
      userId: "user-owner",
      action: "company.updated",
      entity: "company",
      entityId: company.id,
      before: { ruc: "20999999991" },
      after: { ruc: "20999999992" },
    },
    { action: "company.created", before: null, after: { ruc: "20999999991" } },
  ]);
});

test("filters and pages", async ({ newClient }) => {
  const { owner, company } = await createCompany(newClient);
  await owner.patch("/api/v1/company", { data: { legalName: "Otra" } });
  const list = async (query: string) => (await owner.get(`${PATH}?${query}`)).json();
  expect((await list(`entity=company&entityId=${company.id}`)).total).toBe(2);
  expect((await list("entity=product")).total).toBe(0);
  const second = await list("entity=company&page=2&pageSize=1");
  expect(second.entries.map((entry: { action: string }) => entry.action)).toEqual(["company.created"]);
  expect((await owner.get(`${PATH}?pageSize=1000`)).status()).toBe(400);
});

test("searches in the values before and after", async ({ newClient }) => {
  const { owner, tenantId } = await createCompany(newClient);
  await owner.patch("/api/v1/company", { data: { legalName: 'Clavos "100%" \\ Ñandú_1' } });
  await owner.patch("/api/v1/company", { data: { legalName: "Final" } });
  const search = async (data: object) => (await owner.post(`${PATH}/search`, { data })).json();
  const count = async (q: string) => (await search({ q, entity: "company" })).total;
  // Set by one change and replaced by the next one.
  for (const q of ["clavos", 'S "100%" \\', "ñandú_1", " 100% "]) expect(await count(q)).toBe(2);
  expect(await count("final")).toBe(1);
  // Nor the names of the fields, the ids and the times of the row.
  for (const q of ["legal", "at", "e2e-", String(new Date().getUTCFullYear())]) expect(await count(q)).toBe(0);
  // Not wildcards.
  for (const q of ["1%0", "Clavos_", "cl%s", "no está"]) expect(await count(q)).toBe(0);
  // Without `q`, the same as the list.
  expect(await search({ entity: "company", pageSize: 2 })).toEqual(
    await (await owner.get(`${PATH}?entity=company&pageSize=2`)).json(),
  );
  for (const q of ["", "  ", "x".repeat(101), 5]) {
    expect((await owner.post(`${PATH}/search`, { data: { q } })).status()).toBe(400);
  }
  expect((await (await newClient(tenantId, "accountant")).post(`${PATH}/search`, { data: {} })).status()).toBe(403);
  const other = await createCompany(newClient);
  expect((await (await other.owner.post(`${PATH}/search`, { data: { q: "clavos" } })).json()).total).toBe(0);
});

test("filters by days in Lima, both included", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const day = (offset: number) => toLimaDateString(Date.now() + offset * 86_400_000);
  const count = async (params: Record<string, string>) =>
    (await (await owner.get(PATH, { params: { entity: "company", ...params } })).json()).total;
  expect(await count({ from: day(-1), to: day(1) })).toBe(1);
  expect(await count({ from: day(0) })).toBe(1);
  expect(await count({ to: day(0) })).toBe(1);
  expect(await count({ from: day(1) })).toBe(0);
  expect(await count({ to: day(-1) })).toBe(0);
  const wrong: Record<string, string>[] = [
    { from: day(1), to: day(0) },
    { from: "2026-02-30" },
    { to: "ayer" },
    { to: "9999-12-31" },
    { from: "0050-01-01" },
  ];
  for (const params of wrong) {
    expect((await owner.get(PATH, { params })).status()).toBe(400);
  }
});

test("only the owner of the tenant sees it", async ({ newClient }) => {
  const { tenantId } = await createCompany(newClient);
  for (const role of ["sales", "warehouse", "accountant"] as const) {
    expect((await (await newClient(tenantId, role)).get(PATH)).status()).toBe(403);
  }
  const other = await createCompany(newClient);
  expect((await (await other.owner.get(`${PATH}?entity=company`)).json()).total).toBe(1);
});

test("names what the products point to, also what was deleted since", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const add = async (path: string, data: object) => {
    const response = await owner.post(`/api/v1/${path}`, { data, headers: { "Idempotency-Key": randomUUID() } });
    expect(response.status(), await response.text()).toBe(201);
    return Object.values(await response.json())[0] as { id: string };
  };
  const [unit] = (await (await owner.get("/api/v1/units")).json()).units;
  const family = await add("product-families", { name: "Fajas" });
  const group = await add("product-groups", { familyId: family.id, name: "En V" });
  const brand = await add("brands", { name: "Andina" });
  const supplier = await add("parties", {
    docType: "ruc",
    docNumber: "20999999027",
    name: "Importadora Prueba S.A.",
    isSupplier: true,
  });
  await add("brands", { name: "Sin usar" });
  const pointsTo = { familyId: family.id, groupId: group.id, brandId: brand.id, supplierId: supplier.id };
  const product = await add("products", { name: "Faja", unitId: unit.id, ...pointsTo });
  const cleared = { familyId: null, groupId: null, brandId: null, supplierId: null };
  expect((await owner.patch(`/api/v1/products/${product.id}`, { data: cleared })).status()).toBe(200);
  expect((await owner.delete(`/api/v1/brands/${brand.id}`)).status()).toBe(200);
  expect((await owner.patch(`/api/v1/product-families/${family.id}`, { data: { name: "Correas" } })).status()).toBe(
    200,
  );

  // Only the ones of this page, with the name they have now.
  const names = {
    [unit.id]: unit.name,
    [family.id]: "Correas",
    [group.id]: "En V",
    [brand.id]: "Andina",
    [supplier.id]: "Importadora Prueba S.A.",
  };
  const listed = await (await owner.get(`${PATH}?entity=product`)).json();
  expect(listed.total).toBe(2);
  expect(listed.names).toEqual(names);
  const searched = await owner.post(`${PATH}/search`, { data: { entity: "product", q: "faja" } });
  expect((await searched.json()).names).toEqual(names);
  expect((await (await owner.get(`${PATH}?entity=company`)).json()).names).toEqual({});
  const other = await createCompany(newClient);
  // Only its first branch.
  const own = (await (await other.owner.get(`${PATH}?pageSize=100`)).json()).names;
  expect(Object.values(own)).toEqual(["Sucursal principal"]);
});

test("names a branch that was closed", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const response = await owner.post("/api/v1/branches", { data: { name: "Norte", establishmentCode: "0001" } });
  const { branch } = await response.json();
  const { warehouses } = await (await owner.get("/api/v1/warehouses")).json();
  const [warehouse] = warehouses.filter((row: { branchId: string }) => row.branchId === branch.id);
  expect((await owner.patch(`/api/v1/branches/${branch.id}`, { data: { active: false } })).status()).toBe(200);
  const { names } = await (await owner.get(`${PATH}?entity=warehouse&entityId=${warehouse.id}`)).json();
  expect(names).toEqual({ [branch.id]: "Norte" });
});
