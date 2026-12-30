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
  const user = { id: person.id, name: "Luis Soto", email: person.email, isTenantOwner: false };
  expect(await given.json()).toEqual({ user: { ...user, roles: ["sales", "warehouse"] } });
  expect((await (await person.erp.get("/api/v1/me")).json()).roles).toEqual(["sales", "warehouse"]);

  await setRoles(business, person.id, ["accountant"]);
  expect((await (await person.erp.get("/api/v1/me")).json()).roles).toEqual(["accountant"]);
  const list = await (await business.owner.erp.get(PATH)).json();
  expect(list.users).toEqual([
    { ...user, roles: ["accountant"] },
    { id: business.owner.id, name: "Rosa Peña", email: business.owner.email, roles: ["owner"], isTenantOwner: true },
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

test("rejects invalid data and people of another business", async ({ newBusiness, newMember, request }) => {
  const [a, b] = [await newBusiness(), await newBusiness()];
  await openErp(a);
  const stranger = await newMember(b);
  for (const data of [{}, { roles: "sales" }, { roles: ["admin"] }, { roles: [null] }]) {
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
