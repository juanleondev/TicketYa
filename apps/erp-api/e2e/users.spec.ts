import { newTenantId } from "./helpers";
import { type Business, expect, openErp, type Person, signIn, test } from "./ticketya";

const PATH = "/api/v1/users";
const setRoles = ({ owner }: Business, userId: string, roles: string[]) =>
  owner.erp.put(`${PATH}/${userId}/roles`, { data: { roles } });
const statusOf = async ({ erp }: Person, path: string) => (await erp.get(path)).status();

test("the owner gives, changes and takes away access, effective at once", async ({ newBusiness, newMember }) => {
  const business = await newBusiness();
  await openErp(business);
  const person = await newMember(business);
  await signIn(person);
  expect(await statusOf(person, "/api/v1/me")).toBe(403);

  const given = await setRoles(business, person.id, ["warehouse", "sales", "sales"]);
  expect(given.status()).toBe(200);
  const user = { id: person.id, name: "Luis Soto", email: person.email, branches: [], isTenantOwner: false };
  expect(await given.json()).toEqual({ user: { ...user, roles: ["sales", "warehouse"] } });
  expect((await (await person.erp.get("/api/v1/me")).json()).roles).toEqual(["sales", "warehouse"]);

  await setRoles(business, person.id, ["accountant"]);
  expect((await (await person.erp.get("/api/v1/me")).json()).roles).toEqual(["accountant"]);
  const list = await (await business.owner.erp.get(PATH)).json();
  expect(list.users).toEqual([
    { ...user, roles: ["accountant"] },
    {
      id: business.owner.id,
      name: "Rosa Peña",
      email: business.owner.email,
      roles: ["owner"],
      branches: "all",
      isTenantOwner: true,
    },
  ]);

  expect((await (await setRoles(business, person.id, [])).json()).user.roles).toEqual([]);
  expect(await statusOf(person, "/api/v1/me")).toBe(403);
  expect((await setRoles(business, person.id, [])).status()).toBe(409);
  // Again, after having been taken away.
  expect((await setRoles(business, person.id, ["sales"])).status()).toBe(200);
  expect(await statusOf(person, "/api/v1/me")).toBe(200);

  const audit = await (await business.owner.erp.get("/api/v1/audit-log?entity=user_access")).json();
  expect(audit.entries.map((entry: { action: string }) => entry.action)).toEqual([
    "user_access.created",
    "user_access.deleted",
    "user_access.updated",
    "user_access.created",
  ]);
  // Nothing is lost: who took it away, and what they had.
  expect(audit.entries[1]).toMatchObject({
    userId: business.owner.id,
    before: { roles: ["accountant"], deletedAt: null },
    after: { roles: ["accountant"], deletedBy: business.owner.id },
  });
});

test("only an owner manages access; a role only reaches its endpoints", async ({ newBusiness, newMember }) => {
  const business = await newBusiness();
  await openErp(business);
  const person = await newMember(business);
  await signIn(person);
  for (const role of ["sales", "warehouse", "accountant"]) {
    await setRoles(business, person.id, [role]);
    expect(await statusOf(person, "/api/v1/company")).toBe(200);
    for (const path of [PATH, "/api/v1/audit-log"]) expect(await statusOf(person, path)).toBe(403);
    const own = await person.erp.put(`${PATH}/${person.id}/roles`, { data: { roles: ["owner"] } });
    expect(own.status()).toBe(403);
    expect((await person.erp.patch("/api/v1/company", { data: { legalName: "X" } })).status()).toBe(403);
  }
  // Someone made owner of the ERP can do it too, except to the owner of the business.
  await setRoles(business, person.id, ["owner"]);
  expect(await statusOf(person, PATH)).toBe(200);
  const response = await person.erp.put(`${PATH}/${business.owner.id}/roles`, { data: { roles: ["sales"] } });
  expect(response.status()).toBe(409);
  expect(await response.json()).toEqual({ error: "El dueño del negocio siempre tiene acceso a todo." });
});

test("a seller who only has a PIN has a name, but cannot be given access", async ({ newBusiness }) => {
  const business = await newBusiness();
  await openErp(business);
  const { owner } = business;
  const created = await owner.pos.post("/api/v1/admin/sellers", { data: { name: "Beto Ríos", pin: "2580" } });
  expect(created.status()).toBe(201);
  const { users: names } = await (await owner.erp.get(`${PATH}/names`)).json();
  const seller = names.find(({ name }: { name: string }) => name === "Beto Ríos");
  expect(seller).toEqual({ id: expect.any(String), name: "Beto Ríos" });
  const { users } = await (await owner.erp.get(PATH)).json();
  expect(users.map(({ id }: { id: string }) => id)).toEqual([owner.id]);
  expect((await setRoles(business, seller.id, ["sales"])).status()).toBe(404);
});

test("rejects invalid data and people of another business", async ({ newBusiness, newMember, request }) => {
  const [a, b] = [await newBusiness(), await newBusiness()];
  await openErp(a);
  const stranger = await newMember(b);
  for (const data of [
    {},
    { roles: "sales" },
    { roles: ["admin"] },
    { roles: [null] },
    { roles: ["sales"], branches: "x" },
    { roles: ["sales"], branches: ["x"] },
  ]) {
    expect((await a.owner.erp.put(`${PATH}/${stranger.id}/roles`, { data })).status()).toBe(400);
  }
  for (const userId of [stranger.id, b.owner.id, "unknown"]) {
    expect((await setRoles(a, userId, ["sales"])).status()).toBe(404);
  }
  expect((await (await a.owner.erp.get(PATH)).json()).users).toHaveLength(1);
  expect((await request.get(PATH)).status()).toBe(401);
  expect((await request.put(`${PATH}/x/roles`, { data: { roles: [] } })).status()).toBe(401);
});

test("asks for the company first", async ({ newBusiness, newMember }) => {
  const business = await newBusiness();
  await signIn(business.owner);
  const person = await newMember(business);
  const response = await setRoles(business, person.id, ["sales"]);
  expect(response.status()).toBe(404);
  expect(await response.json()).toEqual({ error: "Todavía no registras los datos de tu empresa." });
});

test("changes that arrive together leave one access and lose no history", async ({ newBusiness, newMember }) => {
  const business = await newBusiness();
  await openErp(business);
  const person = await newMember(business);
  const roles = ["sales", "warehouse", "accountant", "owner", "sales", "warehouse"];
  const responses = await Promise.all(roles.map((role) => setRoles(business, person.id, [role])));
  expect(responses.map((response) => response.status())).toEqual(roles.map(() => 200));
  const { entries } = await (await business.owner.erp.get("/api/v1/audit-log?entity=user_access")).json();
  expect(entries).toHaveLength(roles.length);
  expect(new Set(entries.map((entry: { entityId: string }) => entry.entityId)).size).toBe(1);
  // Each change started from what the previous one left.
  entries.reverse();
  for (const [index, { before }] of entries.entries()) {
    expect(before?.roles ?? null).toEqual(index === 0 ? null : entries[index - 1].after.roles);
  }
});

test("a tenant without people in TicketYa has none here", async ({ newClient }) => {
  const owner = await newClient(newTenantId(), "owner");
  expect(await (await owner.get(PATH)).json()).toEqual({ users: [] });
});

test("branches are given and taken away, effective at once", async ({ newBusiness, newMember }) => {
  const business = await newBusiness();
  await openErp(business);
  const { erp } = business.owner;
  const north = await erp.post("/api/v1/branches", { data: { name: "Norte", establishmentCode: "0001" } });
  expect(north.status()).toBe(201);
  const [a, b] = (await (await erp.get("/api/v1/branches")).json()).branches.map(({ id }: { id: string }) => id);
  const person = await newMember(business);
  await signIn(person);
  const set = async (data: object) => {
    const response = await erp.put(`${PATH}/${person.id}/roles`, { data });
    expect(response.status()).toBe(200);
    return (await response.json()).user.branches;
  };
  /** Branches whose series the person sees, or the status that refuses them. */
  const sees = async () => {
    const response = await person.erp.get("/api/v1/document-series");
    if (!response.ok()) return response.status();
    return [...new Set((await response.json()).series.map((row: { branchId: string }) => row.branchId))].sort();
  };
  const both = [a, b].sort();

  // A role without a branch enters the ERP but sees nothing kept per branch.
  expect(await set({ roles: ["sales"] })).toEqual([]);
  expect(await statusOf(person, "/api/v1/me")).toBe(200);
  expect(await sees()).toBe(403);

  expect(await set({ roles: ["sales"], branches: [a, a.toUpperCase()] })).toEqual([a]);
  expect((await (await person.erp.get("/api/v1/me")).json()).branches).toEqual([a]);
  expect(await sees()).toEqual([a]);
  expect(await statusOf(person, `/api/v1/document-series?branchId=${b}`)).toBe(403);
  expect(await set({ roles: ["sales"], branches: [b, a] })).toEqual(both);
  expect(await sees()).toEqual(both);
  // Changing the roles keeps the branches.
  expect(await set({ roles: ["warehouse"] })).toEqual(both);
  expect(await set({ roles: ["warehouse"], branches: [b] })).toEqual([b]);
  expect(await sees()).toEqual([b]);

  // All of them includes the ones created later.
  expect(await set({ roles: ["sales"], branches: "all" })).toBe("all");
  const south = await erp.post("/api/v1/branches", { data: { name: "Sur", establishmentCode: "0002" } });
  expect(await sees()).toEqual([...both, (await south.json()).branch.id].sort());
  expect(await set({ roles: ["sales"], branches: [] })).toEqual([]);
  expect(await sees()).toBe(403);

  // Taking the access away takes the branches too: they do not come back with a new role.
  await set({ roles: ["sales"], branches: [a] });
  expect(await set({ roles: [] })).toEqual([]);
  expect(await set({ roles: ["sales"] })).toEqual([]);
  const listed = (await (await erp.get(PATH)).json()).users.find(({ id }: { id: string }) => id === person.id);
  expect(listed).toMatchObject({ roles: ["sales"], branches: [] });

  const { entries } = await (await erp.get("/api/v1/audit-log?entity=user_access")).json();
  expect(entries[1]).toMatchObject({
    action: "user_access.deleted",
    before: { branches: [a] },
    after: { branches: [] },
  });
});

test("branches of another company or that do not exist are refused, and nothing changes", async ({
  newBusiness,
  newMember,
}) => {
  const [a, b] = [await newBusiness(), await newBusiness()];
  await openErp(a);
  await openErp(b);
  const branchOf = async ({ owner }: Business) =>
    (await (await owner.erp.get("/api/v1/branches")).json()).branches[0].id as string;
  const person = await newMember(a);
  const put = (data: object) => a.owner.erp.put(`${PATH}/${person.id}/roles`, { data });
  const own = await branchOf(a);
  expect((await put({ roles: ["sales"], branches: [own] })).status()).toBe(200);
  for (const id of [await branchOf(b), "01900000-0000-7000-8000-000000000000"]) {
    const response = await put({ roles: ["warehouse"], branches: [own, id] });
    expect(response.status()).toBe(404);
    expect(await response.json()).toEqual({ error: "Sucursal no encontrada." });
  }
  const { users } = await (await a.owner.erp.get(PATH)).json();
  expect(users.find(({ id }: { id: string }) => id === person.id)).toMatchObject({ roles: ["sales"], branches: [own] });
});

test("branch changes that arrive together end in one of them", async ({ newBusiness, newMember }) => {
  const business = await newBusiness();
  await openErp(business);
  const { erp } = business.owner;
  await erp.post("/api/v1/branches", { data: { name: "Norte", establishmentCode: "0001" } });
  const [a, b] = (await (await erp.get("/api/v1/branches")).json()).branches.map(({ id }: { id: string }) => id);
  const person = await newMember(business);
  const wanted = [[a], [b], [a, b].sort(), [], [b], [a]];
  const responses = await Promise.all(
    wanted.map((branches) => erp.put(`${PATH}/${person.id}/roles`, { data: { roles: ["sales"], branches } })),
  );
  expect(responses.map((response) => response.status())).toEqual(wanted.map(() => 200));
  const { users } = await (await erp.get(PATH)).json();
  const { branches } = users.find(({ id }: { id: string }) => id === person.id);
  const { entries } = await (await erp.get("/api/v1/audit-log?entity=user_access")).json();
  expect(branches).toEqual(entries[0].after.branches);
  expect(wanted).toContainEqual(branches);
});

test("everyone reads the names of the people, and only the names", async ({ newBusiness, newMember }) => {
  const business = await newBusiness();
  await openErp(business);
  const person = await newMember(business);
  await setRoles(business, person.id, ["sales"]);
  await signIn(person);
  const { users } = await (await person.erp.get(`${PATH}/names`)).json();
  expect(users).toHaveLength(2);
  expect(users).toContainEqual({ id: person.id, name: "Luis Soto" });
  expect(users).toContainEqual({ id: business.owner.id, name: "Rosa Peña" });
  expect(await statusOf(person, PATH)).toBe(403);
});
