import { randomUUID } from "node:crypto";
import { errorOf } from "./helpers";
import { type Business, expect, openErp, signIn, test } from "./ticketya";

const STORES = "/api/v1/stores";
const BRANCHES = "/api/v1/branches";
const NORTH = { name: "Norte", establishmentCode: "0001" };

/** A second store in TicketYa, made as its owner does. */
async function addStore({ owner }: Business, name: string): Promise<{ id: string; name: string }> {
  const response = await owner.pos.post("/api/v1/admin/stores", { data: { name } });
  expect(response.status()).toBe(201);
  return (await response.json()).store;
}
const storesOf = async ({ owner }: Business) => (await (await owner.erp.get(STORES)).json()).stores;
const mainBranch = async ({ owner }: Business) => (await (await owner.erp.get(BRANCHES)).json()).branches[0];

test("the owner sees every store of the business, also the deactivated ones", async ({ newBusiness }) => {
  const business = await newBusiness();
  await openErp(business);
  const [first, ...rest] = await storesOf(business);
  expect(rest).toEqual([]);
  expect(first).toEqual({ id: expect.any(String), name: expect.any(String), active: true });

  const second = await addStore(business, "Zona Norte");
  const closed = await business.owner.pos.patch(`/api/v1/admin/stores/${second.id}`, { data: { active: false } });
  expect(closed.status()).toBe(200);
  expect(await storesOf(business)).toEqual([first, { id: second.id, name: "Zona Norte", active: false }]);
});

test("nobody else reads them", async ({ newBusiness, newMember, playwright, baseURL }) => {
  const business = await newBusiness();
  await openErp(business);
  const person = await newMember(business);
  await business.owner.erp.put(`/api/v1/users/${person.id}/roles`, {
    data: { roles: ["sales", "warehouse", "accountant"] },
  });
  await signIn(person);
  expect((await person.erp.get(STORES)).status()).toBe(403);
  const stranger = await playwright.request.newContext({ baseURL });
  expect((await stranger.get(STORES)).status()).toBe(401);
  await stranger.dispose();
});

test("a store is linked to one branch, and moves once it is free", async ({ newBusiness }) => {
  const business = await newBusiness();
  await openErp(business);
  const { erp } = business.owner;
  const [store] = await storesOf(business);
  const main = await mainBranch(business);
  const link = (id: string, storeId: string | null) => erp.patch(`${BRANCHES}/${id}`, { data: { storeId } });

  const linked = await link(main.id, store.id);
  expect(linked.status()).toBe(200);
  expect(await linked.json()).toEqual({ branch: { ...main, storeId: store.id } });
  // Sent again, as a retry does.
  expect((await link(main.id, store.id)).status()).toBe(200);

  const taken = [409, "Esa tienda de TicketYa ya está enlazada a otra sucursal."];
  expect(await errorOf(await erp.post(BRANCHES, { data: { ...NORTH, storeId: store.id } }))).toEqual(taken);
  const { branch: north } = await (await erp.post(BRANCHES, { data: NORTH })).json();
  expect(await errorOf(await link(north.id, store.id))).toEqual(taken);

  expect((await link(main.id, null)).status()).toBe(200);
  expect((await link(north.id, store.id)).status()).toBe(200);

  const other = await addStore(business, "Zona Sur");
  const south = { name: "Sur", establishmentCode: "0002", storeId: other.id };
  const created = await erp.post(BRANCHES, { data: south });
  expect(created.status()).toBe(201);
  expect((await created.json()).branch).toMatchObject(south);
});

test("refuses a store that is not of the business", async ({ newBusiness }) => {
  const business = await newBusiness();
  const other = await newBusiness();
  await openErp(business);
  await openErp(other);
  const [foreign] = await storesOf(other);
  const main = await mainBranch(business);
  const { erp } = business.owner;
  for (const storeId of [foreign.id, randomUUID()]) {
    const error = [404, "Esa tienda no está en tu TicketYa."];
    expect(await errorOf(await erp.patch(`${BRANCHES}/${main.id}`, { data: { storeId } }))).toEqual(error);
    expect(await errorOf(await erp.post(BRANCHES, { data: { ...NORTH, storeId } }))).toEqual(error);
  }
  expect((await (await erp.get(BRANCHES)).json()).branches).toEqual([main]);
});
