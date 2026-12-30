import { randomUUID } from "node:crypto";
import { type APIRequestContext, createCompany, errorOf, expect, newTenantId, test } from "./helpers";

const PRODUCTS = "/api/v1/products";
const PATH = `${PRODUCTS}/prices`;
const UNKNOWN = "01900000-0000-7000-8000-00000000ffff";

interface Prices {
  listPrice: string | null;
  minPrice: string | null;
}
interface Product extends Prices {
  id: string;
}

const prices = (listPrice: string | null, minPrice: string | null = null): Prices => ({ listPrice, minPrice });
const change = ({ id, listPrice, minPrice }: Product, after: Prices) => ({
  id,
  before: { listPrice, minPrice },
  after,
});
const save = (client: APIRequestContext, products: unknown, key: string = randomUUID()) =>
  client.post(PATH, { data: { products }, headers: { "Idempotency-Key": key } });

async function setUp(newClient: Parameters<typeof createCompany>[0]) {
  const tenant = await createCompany(newClient);
  const { owner } = tenant;
  const { units } = await (await owner.get("/api/v1/units")).json();
  const add = async (name: string, data: Partial<Prices> = {}): Promise<Product> => {
    const response = await owner.post(PRODUCTS, {
      data: { name, unitId: units[0].id, ...data },
      headers: { "Idempotency-Key": randomUUID() },
    });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).product;
  };
  const read = async ({ id }: Product) => {
    const { product } = await (await owner.get(`${PRODUCTS}/${id}`)).json();
    return prices(product.listPrice, product.minPrice);
  };
  const history = async ({ id }: Product) =>
    (await (await owner.get(`/api/v1/audit-log?entity=product&entityId=${id}`)).json()).entries;
  return { ...tenant, add, read, history };
}

test("changes many prices at once and leaves a trace in each product", async ({ newClient }) => {
  const { owner, add, read, history } = await setUp(newClient);
  const bolt = await add("Perno", { listPrice: "10", minPrice: "8" });
  const nut = await add("Tuerca", { listPrice: "2.50" });
  const agreed = await add("Por acordar", { minPrice: "5" });
  const other = await add("Otro", { listPrice: "10" });
  const response = await save(owner, [
    change(bolt, prices("10.5", "8.40")),
    change(nut, prices(null)),
    change(agreed, prices("999999999.99", "5.25")),
  ]);
  expect([response.status(), await response.json()]).toEqual([200, { updated: 3 }]);
  expect(await Promise.all([bolt, nut, agreed, other].map(read))).toEqual([
    prices("10.50", "8.40"),
    prices(null),
    prices("999999999.99", "5.25"),
    prices("10.00"),
  ]);
  const [entry, ...before] = await history(bolt);
  expect(entry).toMatchObject({
    action: "product.updated",
    before: { listPrice: "10.00", minPrice: "8.00", name: "Perno" },
    after: { listPrice: "10.50", minPrice: "8.40", name: "Perno" },
  });
  expect(before).toHaveLength(1);
  expect(await history(other)).toHaveLength(1);
});

test("all or none: one that cannot change stops the rest", async ({ newClient }) => {
  const { owner, add, read, history } = await setUp(newClient);
  const bolt = await add("Perno", { listPrice: "10", minPrice: "8" });
  const nut = await add("Tuerca", { listPrice: "2.50" });
  const deleted = await add("Eliminado", { listPrice: "1" });
  await owner.delete(`${PRODUCTS}/${deleted.id}`);
  const good = change(bolt, prices("11", "9"));
  const gone = "Uno de los productos ya no existe. Vuelve a ver los precios antes de cambiarlos.";
  for (const [bad, error] of [
    [change(deleted, prices("2")), [404, gone]],
    [change({ ...nut, id: UNKNOWN }, prices("2")), [404, gone]],
    [
      { ...change(nut, prices("3")), before: prices("2.49") },
      [409, 'El precio de "Tuerca" cambió. Vuelve a ver los precios antes de cambiarlos.'],
    ],
    [
      { ...change(nut, prices("3")), before: prices("2.50", "1") },
      [409, 'El precio de "Tuerca" cambió. Vuelve a ver los precios antes de cambiarlos.'],
    ],
    [change(nut, prices("2.5")), [400, 'El precio de "Tuerca" no cambia.']],
    [change(nut, prices("3", "3.01")), [400, "El precio mínimo no puede ser mayor que el precio de lista."]],
  ] as const) {
    expect(await errorOf(await save(owner, [good, bad]))).toEqual(error);
  }
  expect(await read(bolt)).toEqual(prices("10.00", "8.00"));
  expect(await history(bolt)).toHaveLength(1);
});

test("rejects invalid data", async ({ newClient }) => {
  const { owner, add, read } = await setUp(newClient);
  const bolt = await add("Perno", { listPrice: "10" });
  const good = change(bolt, prices("11"));
  const many = Array.from({ length: 1001 }, () => ({ ...good, id: randomUUID() }));
  for (const products of [
    undefined,
    [],
    [good, good],
    [good, { ...good, id: bolt.id.toUpperCase() }],
    many,
    [{ ...good, id: "abc" }],
    [{ id: bolt.id, after: good.after }],
    [{ ...good, name: "Otro" }],
    [{ ...good, after: { listPrice: "11" } }],
    ...["0", "0.00", "-1", "1.234", "1e3", "1000000000", "", 11].map((listPrice) => [
      { ...good, after: { listPrice, minPrice: null } },
    ]),
  ]) {
    expect((await save(owner, products)).status(), JSON.stringify(products)?.slice(0, 200)).toBe(400);
  }
  expect((await owner.post(PATH, { data: { products: [good] } })).status()).toBe(400);
  expect((await owner.post(PATH, { data: "{", headers: { "Idempotency-Key": randomUUID() } })).status()).toBe(400);
  expect(await read(bolt)).toEqual(prices("10.00"));
});

test("a repeated request answers the same and changes the prices once", async ({ newClient }) => {
  const { owner, add, read, history } = await setUp(newClient);
  const bolt = await add("Perno", { listPrice: "10" });
  const key = randomUUID();
  const products = [change(bolt, prices("11"))];
  const responses = await Promise.all(Array.from({ length: 4 }, () => save(owner, products, key)));
  expect(responses.map((response) => response.status())).toEqual([200, 200, 200, 200]);
  expect((await save(owner, [change(bolt, prices("12"))], key)).status()).toBe(422);
  expect(await read(bolt)).toEqual(prices("11.00"));
  expect(await history(bolt)).toHaveLength(2);
});

test("of two people who saw the same prices, only one changes them", async ({ newClient }) => {
  const { tenantId, owner, add, read, history } = await setUp(newClient);
  const warehouse = await newClient(tenantId, "warehouse");
  const all = await Promise.all(["A", "B", "C", "D"].map((name) => add(name, { listPrice: "10" })));
  const raise = all.map((product) => change(product, prices("11")));
  // In opposite orders: they wait for each other, without a deadlock.
  const responses = await Promise.all([save(owner, raise), save(warehouse, raise.toReversed())]);
  expect(responses.map((response) => response.status()).sort()).toEqual([200, 409]);
  for (const product of all) {
    expect(await read(product)).toEqual(prices("11.00"));
    expect(await history(product)).toHaveLength(2);
  }
});

test("at the same time as someone edits one of the products, no change is lost", async ({ newClient }) => {
  const { owner, add, read } = await setUp(newClient);
  const bolt = await add("Perno", { listPrice: "10" });
  const nut = await add("Tuerca", { listPrice: "10" });
  const [bulk, edit] = await Promise.all([
    save(owner, [change(bolt, prices("11")), change(nut, prices("11"))]),
    owner.patch(`${PRODUCTS}/${nut.id}`, { data: { listPrice: "15" } }),
  ]);
  expect(edit.status()).toBe(200);
  expect([200, 409]).toContain(bulk.status());
  // Whoever was second: the edit, or the bulk change that was refused whole.
  expect(await read(nut)).toEqual(prices("15.00"));
  expect(await read(bolt)).toEqual(prices(bulk.status() === 200 ? "11.00" : "10.00"));
});

test("only who may write products, in their own business", async ({ newClient, request }) => {
  const { tenantId, add, read } = await setUp(newClient);
  const { owner: stranger, add: addTheirs, read: readTheirs } = await setUp(newClient);
  const bolt = await add("Perno", { listPrice: "10" });
  const theirs = await addTheirs("Ajeno", { listPrice: "10" });
  const products = [change(bolt, prices("11"))];
  expect((await save(request, products)).status()).toBe(401);
  for (const role of ["sales", "accountant"] as const) {
    expect((await save(await newClient(tenantId, role), products)).status(), role).toBe(403);
  }
  expect((await save(stranger, [change(theirs, prices("11")), ...products])).status()).toBe(404);
  expect((await save(await newClient(newTenantId(), "owner"), products)).status()).toBe(404);
  expect(await read(bolt)).toEqual(prices("10.00"));
  expect(await readTheirs(theirs)).toEqual(prices("10.00"));
  expect((await save(await newClient(tenantId, "warehouse"), products)).status()).toBe(200);
  expect(await read(bolt)).toEqual(prices("11.00"));
});
