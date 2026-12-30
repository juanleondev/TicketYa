import { randomUUID } from "node:crypto";
import { toLimaDateString } from "@ticketya/shared";
import { type APIRequestContext, createCompany, errorOf, expect, test } from "./helpers";

const UNKNOWN = "01900000-0000-7000-8000-00000000ffff";
const DRIVER = { idType: "dni", idNumber: "87654321", firstNames: "Luis", lastNames: "Prueba", licence: "Q87654321" };

/** The three lists follow the same rules. */
const LISTS = [
  {
    path: "/api/v1/carriers",
    one: "carrier",
    many: "carriers",
    typed: { ruc: " 20999999001 ", name: "Transportes  Prueba S.A.", mtcNumber: "15-1234 cnp" },
    saved: { ruc: "20999999001", name: "Transportes Prueba S.A.", mtcNumber: "151234CNP" },
    change: { name: "Otro nombre" },
    other: { ruc: "20999999027", name: "Carga Prueba S.A." },
    repeated: "Ya tienes un transportista con ese RUC.",
    missing: "Transportista no encontrado.",
    wrong: [{}, { ruc: "123" }, { name: "" }, { mtcNumber: "x".repeat(21) }, { extra: 1 }],
  },
  {
    path: "/api/v1/drivers",
    one: "driver",
    many: "drivers",
    typed: { ...DRIVER, licence: "q-87654321" },
    saved: DRIVER,
    change: { licence: "Q12345678" },
    other: { ...DRIVER, idType: "ce", idNumber: "000123456" },
    repeated: "Ya tienes un chofer con ese documento.",
    missing: "Chofer no encontrado.",
    wrong: [{}, { idType: "ruc" }, { idType: "dni", idNumber: "123" }, { firstNames: " " }, { licence: "000000000" }],
  },
  {
    path: "/api/v1/vehicles",
    one: "vehicle",
    many: "vehicles",
    typed: { plate: "abc-123", description: "Camión  blanco" },
    saved: { plate: "ABC123", description: "Camión blanco" },
    change: { description: null },
    other: { plate: "XYZ987" },
    repeated: "Ya tienes un vehículo con esa placa.",
    missing: "Vehículo no encontrado.",
    wrong: [{}, { plate: "" }, { plate: "000-000" }, { description: "x".repeat(101) }, { extra: 1 }],
  },
];
type List = (typeof LISTS)[number];

async function add(client: APIRequestContext, { path, one }: Pick<List, "path" | "one">, data: object) {
  const response = await client.post(path, { data });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json())[one];
}

for (const list of LISTS) {
  const { path, one, many, typed, saved, change, other, repeated, missing, wrong } = list;
  const all = async (client: APIRequestContext) => (await (await client.get(path)).json())[many];

  test.describe(many, () => {
    test("are saved as the guide wants them, changed and deleted, leaving a trace", async ({ newClient }) => {
      const { owner } = await createCompany(newClient);
      const row = await add(owner, list, typed);
      expect(row).toEqual({ id: expect.any(String), ...saved });
      const second = await add(owner, list, other);
      expect(await all(owner)).toHaveLength(2);

      const url = `${path}/${row.id.toUpperCase()}`;
      const changed = await owner.patch(url, { data: change });
      expect([changed.status(), await changed.json()]).toEqual([200, { [one]: { ...row, ...change } }]);
      const deleted = await owner.delete(url);
      expect([deleted.status(), await deleted.json()]).toEqual([200, { ok: true }]);
      expect(await all(owner)).toEqual([second]);
      expect(await errorOf(await owner.delete(url))).toEqual([404, missing]);
      expect(await errorOf(await owner.patch(url, { data: change }))).toEqual([404, missing]);

      const { entries } = await (await owner.get(`/api/v1/audit-log?entity=${one}&entityId=${row.id}`)).json();
      expect(entries.map((entry: { action: string }) => entry.action)).toEqual([
        `${one}.deleted`,
        `${one}.updated`,
        `${one}.created`,
      ]);
      expect(entries[0].after).toMatchObject({ deletedBy: "user-owner", deletedAt: expect.any(String) });
      // It can be saved again.
      expect((await add(owner, list, typed)).id).not.toBe(row.id);
    });

    test("reject invalid data and ids that do not exist", async ({ newClient }) => {
      const { owner } = await createCompany(newClient);
      const row = await add(owner, list, typed);
      for (const part of wrong) {
        const isEmpty = Object.keys(part).length === 0;
        const data = isEmpty ? part : { ...other, ...part };
        expect((await owner.post(path, { data })).status(), JSON.stringify(data)).toBe(400);
        expect((await owner.patch(`${path}/${row.id}`, { data: part })).status(), JSON.stringify(part)).toBe(400);
      }
      expect((await owner.patch(`${path}/abc`, { data: change })).status()).toBe(400);
      expect(await errorOf(await owner.patch(`${path}/${UNKNOWN}`, { data: change }))).toEqual([404, missing]);
      expect(await all(owner)).toEqual([row]);
    });

    test("are not repeated, also when all arrive together", async ({ newClient }) => {
      const { owner } = await createCompany(newClient);
      const results = await Promise.all([typed, saved, typed].map((data) => owner.post(path, { data })));
      expect(results.map((response) => response.status()).sort()).toEqual([201, 409, 409]);
      const second = await add(owner, list, other);
      expect(await errorOf(await owner.patch(`${path}/${second.id}`, { data: saved }))).toEqual([409, repeated]);
      const headers = { "Idempotency-Key": randomUUID() };
      await owner.delete(`${path}/${second.id}`);
      const twice = await Promise.all([1, 2].map(() => owner.post(path, { headers, data: other })));
      expect(twice.map((response) => response.status())).toEqual([201, 201]);
      expect(await all(owner)).toHaveLength(2);
    });

    test("only for those who issue guides, and only of their business", async ({ newClient, request }) => {
      const { tenantId, owner } = await createCompany(newClient);
      const row = await add(owner, list, typed);
      expect((await request.get(path)).status()).toBe(401);
      const accountant = await newClient(tenantId, "accountant");
      expect((await accountant.get(path)).status()).toBe(403);
      expect((await accountant.post(path, { data: other })).status()).toBe(403);
      expect((await accountant.patch(`${path}/${row.id}`, { data: change })).status()).toBe(403);
      expect((await accountant.delete(`${path}/${row.id}`)).status()).toBe(403);
      for (const role of ["sales", "warehouse"] as const) {
        const client = await newClient(tenantId, role);
        expect(await all(client)).toEqual([row]);
        const mine = await add(client, list, other);
        expect((await client.delete(`${path}/${mine.id}`)).status()).toBe(200);
      }
      const { owner: stranger } = await createCompany(newClient);
      expect(await all(stranger)).toEqual([]);
      expect((await stranger.patch(`${path}/${row.id}`, { data: change })).status()).toBe(404);
      expect((await stranger.delete(`${path}/${row.id}`)).status()).toBe(404);
      await add(stranger, list, typed);
    });
  });
}

test("a carrier needs a RUC that exists", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const [carriers] = LISTS as [List];
  const error = [409, "El RUC del transportista no existe. Revísalo."];
  const wrong = { ruc: "20999999002", name: "X" };
  expect(await errorOf(await owner.post(carriers.path, { data: wrong }))).toEqual(error);
  const row = await add(owner, carriers, carriers.typed);
  expect(await errorOf(await owner.patch(`${carriers.path}/${row.id}`, { data: { ruc: wrong.ruc } }))).toEqual(error);
  // The test company has a RUC that does not exist.
  await owner.patch("/api/v1/company", { data: { ruc: "20999999990" } });
  expect(await errorOf(await owner.post(carriers.path, { data: { ruc: "20999999990", name: "X" } }))).toEqual([
    409,
    "El transportista no puede ser tu propia empresa. Elige transporte privado.",
  ]);
  // Leaving out its registration does not clear it; null does.
  const url = `${carriers.path}/${row.id}`;
  expect((await (await owner.patch(url, { data: { name: "Y" } })).json()).carrier.mtcNumber).toBe("151234CNP");
  expect((await (await owner.patch(url, { data: { mtcNumber: null } })).json()).carrier.mtcNumber).toBeNull();
});

test("the document of a driver changes whole", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const row = await add(owner, LISTS[1] as List, DRIVER);
  const url = `/api/v1/drivers/${row.id}`;
  for (const data of [{ idNumber: "000123456" }, { idType: "ce" }, { idType: "dni", idNumber: "000123456" }]) {
    expect((await owner.patch(url, { data })).status(), JSON.stringify(data)).toBe(400);
  }
  const data = { idType: "ce", idNumber: "000123456" };
  expect((await (await owner.patch(url, { data })).json()).driver).toEqual({ ...row, ...data });
});

test("a saved one goes in a guide as it comes, and changing it later does not change the guide", async ({
  newClient,
}) => {
  const { owner } = await createCompany(newClient);
  await owner.patch("/api/v1/company", { data: { address: "Av. Principal 100", ubigeo: "150101" } });
  const { id: driverId, ...driver } = await add(owner, LISTS[1] as List, DRIVER);
  const { plate } = await add(owner, LISTS[2] as List, { plate: "abc-123" });
  const [branch] = (await (await owner.get("/api/v1/branches")).json()).branches;
  const party = { docType: "dni", docNumber: "12345678", name: "Rosa Prueba", isCustomer: true };
  const key = () => ({ "Idempotency-Key": randomUUID() });
  const recipient = await (await owner.post("/api/v1/parties", { data: party, headers: key() })).json();
  const response = await owner.post("/api/v1/despatch-guides", {
    headers: key(),
    data: {
      branchId: branch.id,
      recipientId: recipient.party.id,
      reason: { kind: "sale" },
      transportDate: toLimaDateString(new Date()),
      transport: { kind: "private", plate, driver },
      grossWeight: { value: "1" },
      packages: 1,
      destination: { address: "Jr. Obra 5", ubigeo: "150102" },
      lines: [{ description: "Muestras", quantity: "1" }],
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  const { guide } = await response.json();
  await owner.patch(`/api/v1/drivers/${driverId}`, { data: { lastNames: "Otro" } });
  await owner.delete(`/api/v1/drivers/${driverId}`);
  const { guide: later } = await (await owner.get(`/api/v1/despatch-guides/${guide.id}`)).json();
  expect(later.transport).toEqual({ kind: "private", plate: "ABC123", driver: DRIVER });
});
