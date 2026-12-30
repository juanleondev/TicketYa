import { randomUUID } from "node:crypto";
import { type APIRequestContext, createCompany, errorOf, expect, newTenantId, test } from "./helpers";

const UNKNOWN = "01900000-0000-7000-8000-00000000ffff";

/** The four lists follow the same rules. */
const LISTS = [
  { path: "/api/v1/product-families", one: "family", many: "families", entity: "product_family", missing: "Familia" },
  { path: "/api/v1/product-groups", one: "group", many: "groups", entity: "product_group", missing: "Grupo" },
  { path: "/api/v1/brands", one: "brand", many: "brands", entity: "brand", missing: "Marca" },
  { path: "/api/v1/units", one: "unit", many: "units", entity: "unit", missing: "Unidad" },
] as const;
type List = (typeof LISTS)[number];

async function add(client: APIRequestContext, { path, one }: Pick<List, "path" | "one">, data: object) {
  const response = await client.post(path, { data });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json())[one];
}

const addFamily = (client: APIRequestContext, name = "Tuberías") => add(client, LISTS[0], { name });

/** What each list needs besides the name. */
async function extras(client: APIRequestContext, one: List["one"]): Promise<object> {
  if (one === "group") return { familyId: (await addFamily(client, `Familia ${randomUUID()}`)).id };
  return one === "unit" ? { sunatCode: "MTR" } : {};
}

for (const list of LISTS) {
  const { path, one, many, entity, missing } = list;
  const all = async (client: APIRequestContext) => (await (await client.get(path)).json())[many];
  const names = async (client: APIRequestContext) => (await all(client)).map((row: { name: string }) => row.name);

  test.describe(many, () => {
    test("are created, renamed and deleted, leaving a trace", async ({ newClient }) => {
      const { owner } = await createCompany(newClient);
      const extra = await extras(owner, one);
      const row = await add(owner, list, { name: "  Ñandú ", ...extra });
      expect(row).toEqual({ id: expect.any(String), name: "Ñandú", ...extra });
      expect(await all(owner)).toContainEqual(row);

      const url = `${path}/${row.id.toUpperCase()}`;
      const renamed = await owner.patch(url, { data: { name: "Otro" } });
      expect([renamed.status(), await renamed.json()]).toEqual([200, { [one]: { ...row, name: "Otro" } }]);

      const deleted = await owner.delete(url);
      expect([deleted.status(), await deleted.json()]).toEqual([200, { ok: true }]);
      expect(await names(owner)).not.toContain("Otro");
      expect((await owner.delete(url)).status()).toBe(404);
      expect((await owner.patch(url, { data: { name: "X" } })).status()).toBe(404);

      const { entries } = await (await owner.get(`/api/v1/audit-log?entity=${entity}&entityId=${row.id}`)).json();
      expect(entries.map((entry: { action: string }) => entry.action)).toEqual([
        `${entity}.deleted`,
        `${entity}.updated`,
        `${entity}.created`,
      ]);
      // Soft delete: the row is still there, with who deleted it.
      expect(entries[0].after).toMatchObject({ name: "Otro", deletedBy: "user-owner", deletedAt: expect.any(String) });
      // And its name can be used again.
      expect((await add(owner, list, { name: "Otro", ...extra })).id).not.toBe(row.id);
    });

    test("reject invalid data and ids that do not exist", async ({ newClient }) => {
      const { owner } = await createCompany(newClient);
      const extra = await extras(owner, one);
      const max = one === "unit" ? 32 : 120;
      for (const name of [undefined, null, 5, "", "  ", "\u200b", "x".repeat(max + 1)]) {
        expect(await errorOf(await owner.post(path, { data: { ...extra, name } }))).toEqual([
          400,
          'Dato inválido en "name".',
        ]);
      }
      expect((await owner.post(path, { data: { ...extra, name: "a\u0000b" } })).status()).toBe(400);
      const row = await add(owner, list, { ...extra, name: "x".repeat(max) });
      for (const data of [{}, { name: "" }]) {
        expect((await owner.patch(`${path}/${row.id}`, { data })).status()).toBe(400);
      }
      expect((await owner.patch(`${path}/abc`, { data: { name: "X" } })).status()).toBe(400);
      expect((await owner.delete(`${path}/abc`)).status()).toBe(400);
      expect((await owner.patch(`${path}/${UNKNOWN}`, { data: { name: "X" } })).status()).toBe(404);
      const [status, error] = await errorOf(await owner.delete(`${path}/${UNKNOWN}`));
      expect([status, error]).toEqual([404, expect.stringMatching(new RegExp(`^${missing} no encontrad[oa]\\.$`))]);
    });

    test("a repeated name is a conflict, also when all arrive together", async ({ newClient }) => {
      const { owner } = await createCompany(newClient);
      const extra = await extras(owner, one);
      const results = await Promise.all(
        ["Ñu dos", "ÑU DOS", "N\u0303u  dos", "\u200eÑu\u00a0d\u00ados\u200b"].map((name) =>
          owner.post(path, { data: { ...extra, name } }),
        ),
      );
      expect(results.map((response) => response.status()).sort()).toEqual([201, 409, 409, 409]);
      const other = await add(owner, list, { ...extra, name: "Segunda" });
      const [status, error] = await errorOf(await owner.patch(`${path}/${other.id}`, { data: { name: "ñu dos" } }));
      expect([status, error]).toEqual([409, expect.stringContaining("con ese nombre")]);
      // Changing only the case of its own name is not a conflict.
      expect((await owner.patch(`${path}/${other.id}`, { data: { name: "SEGUNDA" } })).status()).toBe(200);
    });

    test("a repeated request answers the same and writes once", async ({ newClient }) => {
      const { owner } = await createCompany(newClient);
      const data = { ...(await extras(owner, one)), name: "Una vez" };
      const headers = { "Idempotency-Key": randomUUID() };
      const responses = await Promise.all(Array.from({ length: 3 }, () => owner.post(path, { headers, data })));
      expect(responses.map((response) => response.status())).toEqual([201, 201, 201]);
      expect(new Set(await Promise.all(responses.map((response) => response.text()))).size).toBe(1);
      expect((await names(owner)).filter((name: string) => name === "Una vez")).toHaveLength(1);
      expect((await owner.post(path, { headers, data: { ...data, name: "Otra" } })).status()).toBe(422);
    });

    test("need a session and a role that looks after products; every role reads", async ({ newClient, request }) => {
      const { tenantId, owner } = await createCompany(newClient);
      const extra = await extras(owner, one);
      const row = await add(owner, list, { ...extra, name: "Leída" });
      expect((await request.get(path)).status()).toBe(401);
      expect((await request.post(path, { data: { ...extra, name: "X" } })).status()).toBe(401);
      expect((await request.patch(`${path}/${row.id}`, { data: { name: "X" } })).status()).toBe(401);
      expect((await request.delete(`${path}/${row.id}`)).status()).toBe(401);

      for (const role of ["sales", "accountant"] as const) {
        const reader = await newClient(tenantId, role);
        expect(await names(reader)).toContain("Leída");
        expect((await reader.post(path, { data: { ...extra, name: "X" } })).status()).toBe(403);
        expect((await reader.patch(`${path}/${row.id}`, { data: { name: "X" } })).status()).toBe(403);
        expect((await reader.delete(`${path}/${row.id}`)).status()).toBe(403);
      }

      const warehouse = await newClient(tenantId, "warehouse");
      const mine = await add(warehouse, list, { ...extra, name: "Mía" });
      expect((await warehouse.patch(`${path}/${mine.id}`, { data: { name: "Mía 2" } })).status()).toBe(200);
      expect((await warehouse.delete(`${path}/${mine.id}`)).status()).toBe(200);
    });

    test("belong to one tenant", async ({ newClient }) => {
      const { owner } = await createCompany(newClient);
      const { owner: stranger } = await createCompany(newClient);
      const row = await add(owner, list, { ...(await extras(owner, one)), name: "Ajena" });
      expect(await names(stranger)).not.toContain("Ajena");
      expect((await stranger.patch(`${path}/${row.id}`, { data: { name: "X" } })).status()).toBe(404);
      expect((await stranger.delete(`${path}/${row.id}`)).status()).toBe(404);
      expect(await names(owner)).toContain("Ajena");
      await add(stranger, list, { ...(await extras(stranger, one)), name: "Ajena" });
    });
  });
}

test("lists are in Spanish alphabetical order", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const sorted = ["Álamo", "BETA", "casa", "Ñandú", "Olmo", "zeta"];
  for (const name of [...sorted].reverse()) await add(owner, LISTS[2], { name });
  const { brands } = await (await owner.get("/api/v1/brands")).json();
  expect(brands.map((row: { name: string }) => row.name)).toEqual(sorted);
});

test("a new company has the usual units, and nothing else", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  const { units } = await (await owner.get("/api/v1/units")).json();
  expect(units.map((row: { name: string; sunatCode: string }) => `${row.name} ${row.sunatCode}`)).toEqual([
    "Caja BX",
    "Galón GLL",
    "Juego SET",
    "Kilogramo KGM",
    "Litro LTR",
    "Metro MTR",
    "Paquete PK",
    "Par PR",
    "Unidad NIU",
  ]);
  expect(await (await owner.get("/api/v1/brands")).json()).toEqual({ brands: [] });
  // Before the company exists, nothing can be saved.
  const early = await newClient(newTenantId(), "owner");
  expect(await errorOf(await early.post("/api/v1/brands", { data: { name: "X" } }))).toEqual([
    409,
    "Primero registra los datos de tu empresa.",
  ]);
});

test("a unit needs a SUNAT code, which can be corrected", async ({ newClient }) => {
  const { owner } = await createCompany(newClient);
  for (const sunatCode of [undefined, "", "X", "ABCD", "N-U", "UND", "00"]) {
    expect(await errorOf(await owner.post("/api/v1/units", { data: { name: "Rollo", sunatCode } }))).toEqual([
      400,
      'Dato inválido en "sunatCode".',
    ]);
  }
  const unit = await add(owner, LISTS[3], { name: "Rollo", sunatCode: " niu " });
  expect(unit.sunatCode).toBe("NIU");
  const changed = await owner.patch(`/api/v1/units/${unit.id}`, { data: { sunatCode: "MTR" } });
  expect(await changed.json()).toEqual({ unit: { ...unit, sunatCode: "MTR" } });
});

test.describe("families and groups", () => {
  const FAMILY = "/api/v1/product-families";
  const GROUP = "/api/v1/product-groups";

  test("a group belongs to its family for good, and repeats names only across families", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const [pipes, tools] = [await addFamily(owner), await addFamily(owner, "Herramientas")];
    const group = await add(owner, LISTS[1], { familyId: pipes.id, name: "Varios" });
    const other = await add(owner, LISTS[1], { familyId: tools.id.toUpperCase(), name: "Varios" });
    expect(other.familyId).toBe(tools.id);
    expect(await (await owner.get(`${GROUP}?familyId=${pipes.id}`)).json()).toEqual({ groups: [group] });
    expect((await (await owner.get(GROUP)).json()).groups).toHaveLength(2);
    expect((await owner.get(`${GROUP}?familyId=abc`)).status()).toBe(400);
    const moved = await owner.patch(`${GROUP}/${group.id}`, { data: { name: "Otros", familyId: tools.id } });
    expect(moved.status()).toBe(400);
  });

  test("a group needs a family of the same tenant that was not deleted", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const { owner: stranger } = await createCompany(newClient);
    const [family, foreign] = [await addFamily(owner), await addFamily(stranger)];
    await owner.delete(`${FAMILY}/${family.id}`);
    for (const familyId of [family.id, foreign.id, UNKNOWN]) {
      const response = await owner.post(GROUP, { data: { familyId, name: "X" } });
      expect(await errorOf(response)).toEqual([404, "Familia no encontrada."]);
    }
  });

  test("a family with groups is not deleted, not even while one is being added", async ({ newClient }) => {
    const { owner } = await createCompany(newClient);
    const family = await addFamily(owner);
    const group = await add(owner, LISTS[1], { familyId: family.id, name: "PVC" });
    expect(await errorOf(await owner.delete(`${FAMILY}/${family.id}`))).toEqual([
      409,
      "No puedes eliminar la familia porque tiene grupos o productos.",
    ]);
    expect((await owner.delete(`${GROUP}/${group.id}`)).status()).toBe(200);
    expect((await owner.delete(`${FAMILY}/${family.id}`)).status()).toBe(200);

    for (let round = 0; round < 5; round++) {
      const { id } = await addFamily(owner, `Familia ${round}`);
      const [added, deleted] = await Promise.all([
        owner.post(GROUP, { data: { familyId: id, name: "PVC" } }),
        owner.delete(`${FAMILY}/${id}`),
      ]);
      // One of the two wins; never a group left in a deleted family.
      expect([
        [201, 409],
        [404, 200],
      ]).toContainEqual([added.status(), deleted.status()]);
    }
  });
});
