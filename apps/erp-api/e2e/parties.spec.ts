import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { createCompany, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/parties";
const CUSTOMER = { docType: "ruc", docNumber: "20999999019", name: "Constructora Prueba S.A.C.", isCustomer: true };
const SUPPLIER = { docType: "ruc", docNumber: "20999999027", name: "Importadora Prueba S.A.", isSupplier: true };
const DELIVERY = { label: "Obra", address: "Calle Prueba 456", ubigeo: "150140", reference: "Portón verde" };
const UNKNOWN = "01900000-0000-7000-8000-00000000ffff";

async function create(client: APIRequestContext, data: object) {
  const response = await client.post(PATH, { data });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).party;
}

const search = async (client: APIRequestContext, data: object = {}) =>
  (await client.post(`${PATH}/search`, { data })).json();
const names = (body: { parties: { name: string }[] }) => body.parties.map((party) => party.name);
const addAddress = (client: APIRequestContext, id: string, data: object = DELIVERY, key: string = randomUUID()) =>
  client.post(`${PATH}/${id}/addresses`, { data, headers: { "Idempotency-Key": key } });
const audited = async (owner: APIRequestContext, entityId: string) => {
  const { entries } = await (await owner.get(`/api/v1/audit-log?entityId=${entityId}`)).json();
  return entries.map((entry: { action: string }) => entry.action);
};

test.describe("create", () => {
  test("a customer with every field", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const data = {
      ...CUSTOMER,
      tradeName: "  La Constructora ",
      address: "Av. Prueba 123",
      ubigeo: "150101",
      contactName: "Rosa Peña",
      contactPhone: "999 999 999",
      contactEmail: "rosa@example.com",
      taxStatus: "ACTIVO",
      taxCondition: "HABIDO",
      taxCheckedAt: "2026-12-29T15:00:00.000Z",
      sellerName: "Luis",
      paymentTermDays: 30,
      creditLimit: "1500.5",
    };
    const party = await create(owner, data);
    expect(party).toEqual({
      ...data,
      id: expect.any(String),
      tradeName: "La Constructora",
      creditLimit: "1500.50",
      isSupplier: false,
      supplierCurrency: "PEN",
      deletedAt: null,
      addresses: [],
    });
    expect(await (await owner.get(`${PATH}/${party.id}`)).json()).toEqual({ party });
    expect(await audited(owner, party.id)).toEqual(["party.created"]);
  });

  test("a supplier, and a person with each document", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    expect(
      await create(owner, { ...SUPPLIER, supplierCurrency: "USD", contactEmail: " ", address: " " }),
    ).toMatchObject({
      isCustomer: false,
      isSupplier: true,
      supplierCurrency: "USD",
      contactEmail: null,
      address: null,
      paymentTermDays: 0,
      creditLimit: "0.00",
    });
    for (const [docType, docNumber, saved] of [
      ["dni", "00000001", "00000001"],
      ["ce", " x0012345 ", "X0012345"],
      ["passport", "ab1234", "AB1234"],
    ]) {
      const party = await create(owner, { docType, docNumber, name: "Persona", isCustomer: true });
      expect(party.docNumber).toBe(saved);
    }
  });

  test("rejects invalid data", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const bad: [object, string][] = [
      [{ docNumber: "20999999010" }, 'Dato inválido en "docNumber".'], // check digit
      [{ docNumber: "2099999901" }, 'Dato inválido en "docNumber".'],
      [{ docType: "dni", docNumber: "1234567" }, 'Dato inválido en "docNumber".'],
      [{ docType: "dni", docNumber: "123456789" }, 'Dato inválido en "docNumber".'],
      [{ docType: "ce", docNumber: "12-45" }, 'Dato inválido en "docNumber".'],
      [{ docType: "other" }, 'Dato inválido en "docType".'],
      [{ name: " " }, 'Dato inválido en "name".'],
      [{ isCustomer: false }, 'Dato inválido en "isCustomer".'],
      [{ ubigeo: "15010" }, 'Dato inválido en "ubigeo".'],
      [{ contactEmail: "x" }, 'Dato inválido en "contactEmail".'],
      [{ creditLimit: "-1" }, 'Dato inválido en "creditLimit".'],
      [{ creditLimit: "1.001" }, 'Dato inválido en "creditLimit".'],
      [{ creditLimit: 10 }, 'Dato inválido en "creditLimit".'],
      [{ paymentTermDays: 1.5 }, 'Dato inválido en "paymentTermDays".'],
      [{ supplierCurrency: "EUR" }, 'Dato inválido en "supplierCurrency".'],
      [{ docType: "dni", docNumber: "12345678", isSupplier: true }, "Un proveedor necesita RUC."],
    ];
    for (const [change, error] of bad) {
      const response = await owner.post(PATH, { data: { ...CUSTOMER, ...change } });
      expect([response.status(), await response.json()], JSON.stringify(change)).toEqual([400, { error }]);
    }
    expect((await search(owner)).total).toBe(0);
  });

  test("a repeated document is a conflict, also when both arrive together", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const responses = await Promise.all(Array.from({ length: 5 }, () => owner.post(PATH, { data: CUSTOMER })));
    expect(responses.map((response) => response.status()).sort()).toEqual([201, 409, 409, 409, 409]);
    const again = await owner.post(PATH, { data: { ...SUPPLIER, docNumber: CUSTOMER.docNumber } });
    expect(await again.json()).toEqual({ error: "Ya tienes un cliente o proveedor con este documento." });
    // Another tenant may have the same one.
    await create((await createCompany(newClient)).owner, CUSTOMER);
  });

  test("a repeated request answers the same and writes once", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const headers = { "Idempotency-Key": randomUUID() };
    const [first, second] = [
      await owner.post(PATH, { headers, data: CUSTOMER }),
      await owner.post(PATH, { headers, data: CUSTOMER }),
    ];
    expect([first.status(), second.status()]).toEqual([201, 201]);
    expect(await second.text()).toBe(await first.text());
  });

  test("needs the company first", async ({ newClient }) => {
    const owner = await newClient(newTenantId(), "owner");
    const response = await owner.post(PATH, { data: CUSTOMER });
    expect(response.status()).toBe(409);
    expect(await response.json()).toEqual({ error: "Primero registra los datos de tu empresa." });
  });
});

test.describe("update", () => {
  test("changes only what it receives, and leaves a trace", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const party = await create(owner, { ...CUSTOMER, address: "Av. Prueba 123", contactName: "Rosa" });
    const response = await owner.patch(`${PATH}/${party.id}`, { data: { address: null, tradeName: "Nueva" } });
    expect(response.status()).toBe(200);
    expect((await response.json()).party).toEqual({ ...party, address: null, tradeName: "Nueva" });
    expect(names(await search(owner, { q: "nueva" }))).toEqual([CUSTOMER.name]);
    expect(await audited(owner, party.id)).toEqual(["party.updated", "party.created"]);
    for (const data of [{}, { name: "" }, { document: { docType: "ruc", docNumber: "20999999010" } }]) {
      expect((await owner.patch(`${PATH}/${party.id}`, { data })).status()).toBe(400);
    }
  });

  test("a customer becomes a supplier too, and keeps at least one role", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const party = await create(owner, CUSTOMER);
    const patch = (data: object) => owner.patch(`${PATH}/${party.id}`, { data });
    expect((await (await patch({ isSupplier: true })).json()).party).toMatchObject({
      isCustomer: true,
      isSupplier: true,
    });
    expect((await patch({ isCustomer: false })).status()).toBe(200);
    const none = await patch({ isSupplier: false });
    expect([none.status(), await none.json()]).toEqual([400, { error: "Debe ser cliente, proveedor o ambos." }]);

    const person = await create(owner, { docType: "dni", docNumber: "12345678", name: "Persona", isCustomer: true });
    expect((await owner.patch(`${PATH}/${person.id}`, { data: { isSupplier: true } })).status()).toBe(400);
  });

  test("a new document forgets the tax status of the old one", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const other = await create(owner, SUPPLIER);
    const party = await create(owner, { ...CUSTOMER, taxStatus: "ACTIVO", taxCheckedAt: "2026-12-29T15:00:00Z" });
    const document = { docType: "ruc", docNumber: "20999999035" };
    const patch = (data: object) => owner.patch(`${PATH}/${party.id}`, { data });
    const same = await patch({ document: { docType: "ruc", docNumber: CUSTOMER.docNumber } });
    expect((await same.json()).party).toMatchObject({ taxStatus: "ACTIVO" });
    const changed = await patch({ document });
    expect((await changed.json()).party).toMatchObject({ ...document, taxStatus: null, taxCheckedAt: null });
    expect((await patch({ document: { docType: "ruc", docNumber: other.docNumber } })).status()).toBe(409);
  });

  test("rejects fields it does not know, and dates that do not exist", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const { id } = await create(owner, CUSTOMER);
    for (const data of [
      { docNumber: "20999999035" },
      { taxCheckedAt: "0000-06-01T00:00:00Z" },
      { taxCheckedAt: "9999-12-31T23:59:59-23:59" },
    ]) {
      expect((await owner.patch(`${PATH}/${id}`, { data })).status()).toBe(400);
    }
  });

  test("an id in upper case is the same party, also in its history", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const { id } = await create(owner, CUSTOMER);
    const { address } = await (await addAddress(owner, id)).json();
    const url = `${PATH}/${id.toUpperCase()}`;
    const label = { data: { label: "X" } };
    expect((await owner.patch(`${url}/addresses/${address.id.toUpperCase()}`, label)).status()).toBe(200);
    expect((await owner.delete(url)).status()).toBe(200);
    expect(await audited(owner, id)).toEqual(["party.deleted", "party.created"]);
    expect(await audited(owner, address.id)).toEqual(["party_address.updated", "party_address.created"]);
  });

  test("concurrent changes to different fields are all kept", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const { id } = await create(owner, CUSTOMER);
    const changes = { tradeName: "A", address: "B", contactName: "C", contactPhone: "D", sellerName: "E" };
    await Promise.all(
      Object.entries(changes).map(([key, value]) => owner.patch(`${PATH}/${id}`, { data: { [key]: value } })),
    );
    expect((await (await owner.get(`${PATH}/${id}`)).json()).party).toMatchObject(changes);
  });
});

test.describe("delete", () => {
  test("hides it, keeps it by id and frees the document", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const party = await create(owner, CUSTOMER);
    const url = `${PATH}/${party.id}`;
    expect(await (await owner.delete(url)).json()).toEqual({ ok: true });
    expect((await search(owner)).total).toBe(0);
    expect((await (await owner.get(url)).json()).party).toEqual({ ...party, deletedAt: expect.any(String) });
    expect(await audited(owner, party.id)).toEqual(["party.deleted", "party.created"]);

    expect((await owner.delete(url)).status()).toBe(404);
    expect((await owner.patch(url, { data: { name: "X" } })).status()).toBe(404);
    expect((await addAddress(owner, party.id)).status()).toBe(404);
    expect((await create(owner, CUSTOMER)).id).not.toBe(party.id);
  });
});

test.describe("delivery addresses", () => {
  test("are added, changed and removed", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const { id } = await create(owner, CUSTOMER);
    const first = await addAddress(owner, id);
    expect(first.status()).toBe(201);
    const { address } = await first.json();
    expect(address).toEqual({ ...DELIVERY, id: expect.any(String) });
    const second = (await (await addAddress(owner, id, { address: "Otra 789" })).json()).address;
    const list = async () => (await (await owner.get(`${PATH}/${id}`)).json()).party.addresses;
    expect(await list()).toEqual([address, second]);

    const url = `${PATH}/${id}/addresses/${address.id}`;
    const changed = await owner.patch(url, { data: { label: "Almacén", reference: "" } });
    expect(await changed.json()).toEqual({ address: { ...address, label: "Almacén", reference: null } });
    expect(await (await owner.delete(url)).json()).toEqual({ ok: true });
    expect(await list()).toEqual([second]);
    expect((await owner.delete(url)).status()).toBe(404);
    expect((await owner.patch(url, { data: { label: "X" } })).status()).toBe(404);
    expect(await audited(owner, address.id)).toEqual([
      "party_address.deleted",
      "party_address.updated",
      "party_address.created",
    ]);
  });

  test("reject invalid data, and need a key so a retry adds only one", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const { id } = await create(owner, CUSTOMER);
    expect((await addAddress(owner, id, { address: "" })).status()).toBe(400);
    expect((await addAddress(owner, id, { ...DELIVERY, ubigeo: "1" })).status()).toBe(400);
    expect((await owner.post(`${PATH}/${id}/addresses`, { data: DELIVERY })).status()).toBe(400);
    const key = randomUUID();
    await Promise.all(Array.from({ length: 3 }, () => addAddress(owner, id, DELIVERY, key)));
    expect((await (await owner.get(`${PATH}/${id}`)).json()).party.addresses).toHaveLength(1);
  });

  test("are reached only through their own customer", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const { id } = await create(owner, CUSTOMER);
    const other = await create(owner, SUPPLIER);
    const { address } = await (await addAddress(owner, id)).json();
    const url = `${PATH}/${other.id}/addresses/${address.id}`;
    expect((await owner.patch(url, { data: { label: "X" } })).status()).toBe(404);
    expect((await owner.delete(url)).status()).toBe(404);
    expect((await owner.delete(`${PATH}/${id}/addresses/${UNKNOWN}`)).status()).toBe(404);
  });
});

test("search finds by words without accents, by document and by role, in pages", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  await create(owner, { ...CUSTOMER, name: "Ñandú Construcción S.A.C.", tradeName: "D'Águila" });
  await create(owner, SUPPLIER);
  await create(owner, { ...CUSTOMER, docNumber: "20999999035", name: "Ambos S.A.", isSupplier: true });
  const find = async (data: object) => names(await search(owner, data));
  expect(await find({ q: "construccion sac" })).toEqual(["Ñandú Construcción S.A.C."]);
  expect(await find({ q: "D´AGUILA nandu" })).toEqual(["Ñandú Construcción S.A.C."]);
  expect(await find({ q: "2099999902" })).toEqual([SUPPLIER.name]);
  expect(await find({ q: "%" })).toHaveLength(3);
  expect(await find({ q: "nadie" })).toEqual([]);
  expect(await find({ role: "supplier" })).toEqual(["Ambos S.A.", SUPPLIER.name]);
  expect(await find({ role: "customer" })).toEqual(["Ambos S.A.", "Ñandú Construcción S.A.C."]);
  // Without its content type, the filters would be ignored.
  const plain = { headers: { "Content-Type": "text/plain" }, data: '{"q":"nadie"}' };
  expect((await owner.post(`${PATH}/search`, plain)).status()).toBe(400);
  const page = await search(owner, { page: 2, pageSize: 2 });
  expect(page).toMatchObject({ page: 2, pageSize: 2, total: 3 });
  expect(page.parties).toHaveLength(1);
  for (const data of [{ role: "x" }, { pageSize: 1000 }, { q: 1 }]) {
    expect((await owner.post(`${PATH}/search`, { data })).status()).toBe(400);
  }
});

test("lists in Spanish alphabetical order", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const sorted = ["Álvarez", "BETO", "constructora", "Ñandú", "Olmos", "ZAPATERÍA"];
  for (const [index, name] of [...sorted].reverse().entries()) {
    await create(owner, { docType: "dni", docNumber: `1000000${index}`, name, isCustomer: true });
  }
  expect(names(await search(owner))).toEqual(sorted);
});

test.describe("lookup", () => {
  const lookup = (client: APIRequestContext, docType: string, docNumber: string) =>
    client.post(`${PATH}/lookup`, { data: { docType, docNumber } });

  test("fills in the data of a RUC and of a DNI", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const body = await (await lookup(owner, "ruc", "20999999019")).json();
    expect(body).toEqual({
      status: "found",
      data: {
        name: "EMPRESA DE PRUEBA 901 S.A.C.",
        address: "AV. EJEMPLO 123, LIMA - LIMA - LIMA",
        ubigeo: "150101",
        taxStatus: "ACTIVO",
        taxCondition: "HABIDO",
        taxCheckedAt: expect.any(String),
      },
    });
    // What it answers can be saved as it is.
    await create(owner, { docType: "ruc", docNumber: "20999999019", isCustomer: true, ...body.data });
    const person = await (await lookup(owner, "dni", "12345678")).json();
    expect(person).toMatchObject({ status: "found", data: { name: "PERSONA DE PRUEBA 678", address: null } });
  });

  test("answers our own data first, only of this tenant", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const { addresses: _, ...party } = await create(owner, CUSTOMER);
    expect(await (await lookup(owner, "ruc", CUSTOMER.docNumber)).json()).toEqual({ status: "registered", party });
    const other = await createCompany(newClient);
    expect((await (await lookup(other.owner, "ruc", CUSTOMER.docNumber)).json()).status).toBe("found");
    await owner.delete(`${PATH}/${party.id}`);
    expect((await (await lookup(owner, "ruc", CUSTOMER.docNumber)).json()).status).toBe("found");
  });

  test("says when it does not exist or the service fails, and the data can be typed", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    expect(await (await lookup(owner, "dni", "12345404")).json()).toEqual({ status: "not_found" });
    const failed = await lookup(owner, "dni", "12345500");
    expect([failed.status(), await failed.json()]).toEqual([200, { status: "unavailable" }]);
    await create(owner, { docType: "dni", docNumber: "12345500", name: "Escrito a mano", isCustomer: true });
  });

  test("rejects invalid documents before asking", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    for (const [type, number] of [
      ["ruc", "20999999010"],
      ["dni", "1"],
      ["ce", "X0012345"],
    ] as const) {
      expect((await lookup(owner, type, number)).status()).toBe(400);
    }
  });
});

test("roles: all register, only the owner and the accountant give credit or delete", async ({ newClient }) => {
  const { tenantId } = await createCompany(newClient);
  const accountant = await newClient(tenantId, "accountant");
  const denied = { error: "No tienes permiso para cambiar el crédito de un cliente." };
  for (const [role, docNumber] of [
    ["sales", "20999999019"],
    ["warehouse", "20999999027"],
  ] as const) {
    const client = await newClient(tenantId, role);
    const refused = await client.post(PATH, { data: { ...CUSTOMER, docNumber, creditLimit: "100" } });
    expect([refused.status(), await refused.json()]).toEqual([403, denied]);
    const { id } = await create(client, { ...CUSTOMER, docNumber });
    const url = `${PATH}/${id}`;
    expect((await client.patch(url, { data: { paymentTermDays: 30 } })).status()).toBe(403);
    expect((await accountant.patch(url, { data: { paymentTermDays: 30, creditLimit: "100" } })).status()).toBe(200);
    // A form that sends everything back unchanged is fine.
    const form = { name: "Otro", paymentTermDays: 30, creditLimit: "100.0" };
    expect((await client.patch(url, { data: form })).status()).toBe(200);
    expect((await addAddress(client, id)).status()).toBe(201);
    expect((await client.delete(url)).status()).toBe(403);
    expect((await accountant.delete(url)).status()).toBe(200);
  }
});

test("approved credit does not pass to another document", async ({ newClient }) => {
  const { tenantId, owner } = await createCompany(newClient);
  const { id } = await create(owner, { ...CUSTOMER, creditLimit: "5000", paymentTermDays: 60 });
  const sales = await newClient(tenantId, "sales");
  const document = { docType: "ruc", docNumber: "20999999035" };
  const patch = (client: APIRequestContext, data: object) => client.patch(`${PATH}/${id}`, { data });
  expect((await patch(sales, { document })).status()).toBe(403);
  // Nor can it be erased that way.
  expect((await patch(sales, { document, creditLimit: "0", paymentTermDays: 0 })).status()).toBe(403);
  const changed = await patch(owner, { document });
  expect((await changed.json()).party).toMatchObject({ ...document, creditLimit: "0.00", paymentTermDays: 0 });
  expect((await patch(sales, { document: { docType: "dni", docNumber: "12345678" } })).status()).toBe(200);
});

test("another tenant reaches nothing, and unknown ids are not found", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const { id } = await create(owner, CUSTOMER);
  const { address } = await (await addAddress(owner, id)).json();
  const stranger = (await createCompany(newClient)).owner;
  expect((await search(stranger)).total).toBe(0);
  const attempts = (client: APIRequestContext, party: string, delivery: string) =>
    Promise.all([
      client.get(`${PATH}/${party}`),
      client.patch(`${PATH}/${party}`, { data: { name: "X" } }),
      client.delete(`${PATH}/${party}`),
      addAddress(client, party),
      client.patch(`${PATH}/${party}/addresses/${delivery}`, { data: { label: "X" } }),
      client.delete(`${PATH}/${party}/addresses/${delivery}`),
    ]);
  for (const response of [
    ...(await attempts(stranger, id, address.id)),
    ...(await attempts(owner, UNKNOWN, UNKNOWN)),
  ]) {
    expect(response.status()).toBe(404);
  }
  for (const response of await attempts(owner, "x", "x")) expect(response.status()).toBe(400);
  expect((await (await owner.get(`${PATH}/${id}`)).json()).party).toMatchObject({
    name: CUSTOMER.name,
    addresses: [address],
  });
});

test("every endpoint needs a session", async ({ request }) => {
  const url = `${PATH}/${UNKNOWN}`;
  for (const response of await Promise.all([
    request.post(`${PATH}/search`, { data: {} }),
    request.post(`${PATH}/lookup`, { data: { docType: "dni", docNumber: "12345678" } }),
    request.post(PATH, { data: CUSTOMER }),
    request.get(url),
    request.patch(url, { data: { name: "X" } }),
    request.delete(url),
    addAddress(request, UNKNOWN),
    request.patch(`${url}/addresses/${UNKNOWN}`, { data: { label: "X" } }),
    request.delete(`${url}/addresses/${UNKNOWN}`),
  ])) {
    expect(response.status()).toBe(401);
  }
});
