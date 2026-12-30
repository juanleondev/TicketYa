import { randomUUID } from "node:crypto";
import { COMPANY, createCompany, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/company";

test("the owner creates, reads and updates the company", async ({ newClient }) => {
  const { owner, company } = await createCompany(newClient);
  expect(company).toEqual({ id: expect.any(String), ...COMPANY });
  expect(await (await owner.get(PATH)).json()).toEqual({ company });

  const updated = await owner.patch(PATH, { data: { legalName: "  Ferretería Nueva S.A.C.  " } });
  expect(updated.status()).toBe(200);
  expect(await updated.json()).toEqual({ company: { ...company, legalName: "Ferretería Nueva S.A.C." } });
});

test("rejects invalid data", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const bad = [
    { data: { ...COMPANY, ruc: "123" }, error: 'Dato inválido en "ruc".' },
    { data: { ruc: COMPANY.ruc }, error: 'Dato inválido en "legalName".' },
    { data: { ...COMPANY, legalName: "x".repeat(201) }, error: 'Dato inválido en "legalName".' },
  ];
  for (const { data, error } of bad) {
    const response = await owner.post(PATH, { data });
    expect(response.status()).toBe(400);
    expect(await response.json()).toEqual({ error });
  }
  expect((await owner.patch(PATH, { data: {} })).status()).toBe(400);
  const headers = { "Content-Type": "application/json" };
  // A buffer, because Playwright turns a string that is not JSON into one that is.
  const malformed = await owner.post(PATH, { headers, data: Buffer.from("{") });
  expect(malformed.status()).toBe(400);
  expect(await malformed.json()).toEqual({ error: "Datos inválidos." });
  // NUL is valid JSON, but Postgres cannot store it.
  expect((await owner.patch(PATH, { data: { legalName: "a\u0000b" } })).status()).toBe(400);
});

test("only the owner writes; every role reads", async ({ newClient }) => {
  const { tenantId, company } = await createCompany(newClient);
  for (const role of ["sales", "warehouse", "accountant"] as const) {
    const client = await newClient(tenantId, role);
    expect((await client.post(PATH, { data: COMPANY })).status()).toBe(403);
    expect((await client.patch(PATH, { data: COMPANY })).status()).toBe(403);
    expect(await (await client.get(PATH)).json()).toEqual({ company });
  }
});

test("another tenant neither sees nor changes it", async ({ newClient }) => {
  const { owner, company } = await createCompany(newClient);
  const stranger = await newClient(newTenantId(), "owner");
  expect((await stranger.get(PATH)).status()).toBe(404);
  expect((await stranger.patch(PATH, { data: { legalName: "Otra" } })).status()).toBe(404);
  expect(await (await owner.get(PATH)).json()).toEqual({ company });
});

test("a second company is a conflict, also when both arrive together", async ({ newClient }) => {
  const owner = await newClient(newTenantId(), "owner");
  const statuses = await Promise.all(
    Array.from({ length: 5 }, async () => (await owner.post(PATH, { data: COMPANY })).status()),
  );
  expect(statuses.sort()).toEqual([201, 409, 409, 409, 409]);
});

test("a repeated request answers the same and writes once", async ({ newClient }) => {
  const owner = await newClient(newTenantId(), "owner");
  const headers = { "Idempotency-Key": randomUUID() };
  const responses = await Promise.all(Array.from({ length: 5 }, () => owner.post(PATH, { headers, data: COMPANY })));
  expect(responses.map((response) => response.status())).toEqual([201, 201, 201, 201, 201]);
  expect(new Set(await Promise.all(responses.map((response) => response.text()))).size).toBe(1);
  expect((await (await owner.get("/api/v1/audit-log")).json()).total).toBe(1);

  const other = await owner.post(PATH, { headers, data: { ...COMPANY, legalName: "Otra" } });
  expect(other.status()).toBe(422);
  for (const key of ["x", ""]) {
    const response = await owner.post(PATH, { headers: { "Idempotency-Key": key }, data: COMPANY });
    expect(response.status()).toBe(400);
  }
});

test("concurrent updates lose no change", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const names = Array.from({ length: 10 }, (_, index) => `Nombre ${index}`);
  await Promise.all(names.map((legalName) => owner.patch(PATH, { data: { legalName } })));
  const { entries } = await (await owner.get("/api/v1/audit-log?entity=company")).json();
  const updates = entries.filter((entry: { action: string }) => entry.action === "company.updated").reverse();
  expect(updates.map((entry: { after: { legalName: string } }) => entry.after.legalName).sort()).toEqual(names);
  // Each update started from what the previous one left.
  let current = COMPANY.legalName;
  for (const { before, after } of updates) {
    expect(before.legalName).toBe(current);
    current = after.legalName;
  }
});
