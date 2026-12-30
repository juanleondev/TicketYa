import { randomUUID } from "node:crypto";
import { COMPANY, createCompany, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/company";

test("the owner creates, reads and updates the company", async ({ newClient }) => {
  const { owner, company } = await createCompany(newClient);
  expect(company).toEqual({
    id: expect.any(String),
    ...COMPANY,
    address: null,
    ubigeo: null,
    allowNegativeStock: true,
    logoId: null,
  });
  expect(await (await owner.get(PATH)).json()).toEqual({ company });

  const updated = await owner.patch(PATH, { data: { legalName: "  Ferretería Nueva S.A.C.  " } });
  expect(updated.status()).toBe(200);
  expect(await updated.json()).toEqual({ company: { ...company, legalName: "Ferretería Nueva S.A.C." } });

  const place = { address: "Av. Grau 123", ubigeo: "150101" };
  expect((await (await owner.patch(PATH, { data: place })).json()).company).toMatchObject(place);
  // Selling without stock is allowed until the owner says otherwise.
  const strict = await owner.patch(PATH, { data: { allowNegativeStock: false } });
  expect((await strict.json()).company).toMatchObject({ allowNegativeStock: false });
  expect((await owner.patch(PATH, { data: { allowNegativeStock: null } })).status()).toBe(400);
  const cleared = await owner.patch(PATH, { data: { address: null } });
  expect((await cleared.json()).company).toMatchObject({ address: null, ubigeo: "150101" });
});

test("a new company gets one branch, its warehouse, series and the IGV rate", async ({ newClient }) => {
  const tenantId = newTenantId();
  const owner = await newClient(tenantId, "owner");
  const place = { address: "Av. Grau 123", ubigeo: "150101" };
  expect((await owner.post(PATH, { data: { ...COMPANY, ...place } })).status()).toBe(201);

  const { branches } = await (await owner.get("/api/v1/branches")).json();
  const branch = { name: "Sucursal principal", establishmentCode: "0000", phone: null, storeId: null, active: true };
  expect(branches).toEqual([{ id: expect.any(String), ...branch, ...place }]);
  const { warehouses } = await (await owner.get("/api/v1/warehouses")).json();
  const warehouse = { branchId: branches[0].id, name: "Almacén principal", isDefault: true, active: true };
  expect(warehouses).toEqual([{ id: expect.any(String), ...warehouse }]);
  const { series } = await (await owner.get("/api/v1/document-series")).json();
  const unused = { branchId: branches[0].id, nextNumber: 1, lastNumber: null, active: true };
  expect(series).toEqual(
    [
      { type: "boleta", series: "B001" },
      { type: "boleta_credit_note", series: "BC01" },
      { type: "factura", series: "F001" },
      { type: "factura_credit_note", series: "FC01" },
      { type: "despatch_guide", series: "T001" },
    ].map((row) => ({ id: expect.any(String), ...unused, ...row })),
  );
  const { current, rates } = await (await owner.get("/api/v1/igv-rates")).json();
  expect(current).toMatchObject({ validFrom: "2011-03-01", percentage: "18.00" });
  expect(rates).toEqual([current]);
});

test("rejects invalid data", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const bad = [
    { data: { ...COMPANY, ruc: "123" }, error: 'Dato inválido en "ruc".' },
    { data: { ruc: COMPANY.ruc }, error: 'Dato inválido en "legalName".' },
    { data: { ...COMPANY, legalName: "x".repeat(201) }, error: 'Dato inválido en "legalName".' },
    { data: { ...COMPANY, ubigeo: "990101" }, error: 'Dato inválido en "ubigeo".' },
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
  expect((await (await owner.get("/api/v1/audit-log?entity=company")).json()).total).toBe(1);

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

test.describe("logo", () => {
  const LOGO = `${PATH}/logo`;
  const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const png = (bytes = PNG) => ({ contentType: "image/png", data: bytes.toString("base64") });

  test("is uploaded, replaced, read by every role and removed", async ({ newClient }) => {
    const { owner, tenantId, company } = await createCompany(newClient);
    expect((await owner.get(LOGO)).status()).toBe(404);
    expect((await owner.delete(LOGO)).status()).toBe(404);
    const first = (await (await owner.put(LOGO, { data: png() })).json()).company;
    expect(first).toEqual({ ...company, logoId: expect.any(String) });

    const jpeg = { contentType: "image/jpeg", data: Buffer.from("ffd8ffe000104a46", "hex").toString("base64") };
    const second = (await (await owner.put(LOGO, { data: jpeg })).json()).company;
    expect(second.logoId).not.toBe(first.logoId);
    const file = await (await newClient(tenantId, "sales")).get(LOGO);
    expect(file.headers()).toMatchObject({ "content-type": "image/jpeg", "x-content-type-options": "nosniff" });
    expect((await file.body()).toString("base64")).toBe(jpeg.data);

    expect((await (await owner.delete(LOGO)).json()).company.logoId).toBeNull();
    expect((await owner.get(LOGO)).status()).toBe(404);
  });

  test("rejects other files and files that are too large", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const full = Buffer.concat([PNG, Buffer.alloc(256 * 1024 - PNG.length)]);
    expect((await owner.put(LOGO, { data: png(full) })).status()).toBe(200);
    const bad = [
      { ...png(), contentType: "image/svg+xml" },
      { ...png(), contentType: "image/jpeg" },
      { ...png(), data: "%%%" },
      png(Buffer.concat([full, Buffer.alloc(1)])),
      png(Buffer.concat([full, Buffer.alloc(3)])),
    ];
    for (const data of bad) expect((await owner.put(LOGO, { data })).status()).toBe(400);
  });

  test("only the owner of the tenant changes it", async ({ newClient }) => {
    const { owner, tenantId } = await createCompany(newClient);
    expect((await owner.put(LOGO, { data: png() })).status()).toBe(200);
    const sales = await newClient(tenantId, "sales");
    expect((await sales.put(LOGO, { data: png() })).status()).toBe(403);
    expect((await sales.delete(LOGO)).status()).toBe(403);
    const other = await createCompany(newClient);
    expect((await other.owner.get(LOGO)).status()).toBe(404);
    expect((await other.owner.delete(LOGO)).status()).toBe(404);
    const nobody = await newClient(newTenantId(), "owner");
    expect((await nobody.put(LOGO, { data: png() })).status()).toBe(404);
    expect((await owner.get(LOGO)).status()).toBe(200);
  });

  test("uploads that arrive together leave one logo", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const responses = await Promise.all(Array.from({ length: 5 }, () => owner.put(LOGO, { data: png() })));
    expect(responses.map((response) => response.status())).toEqual([200, 200, 200, 200, 200]);
    expect((await owner.get(LOGO)).status()).toBe(200);
  });
});
