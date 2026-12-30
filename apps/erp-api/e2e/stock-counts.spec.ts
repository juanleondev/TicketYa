import { randomUUID } from "node:crypto";
import { type APIRequestContext, errorOf, expect, test } from "./helpers";
import { createStock, post } from "./stock";

const PATH = "/api/v1/stock-counts";
type Stock = Awaited<ReturnType<typeof createStock>>;

const start = ({ from }: Stock, client: APIRequestContext, more: object = {}) =>
  post(client, "stock-counts", { warehouseId: from.id, ...more });
async function started(stock: Stock, more: object = {}) {
  const response = await start(stock, stock.owner, more);
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).count as { id: string; number: number; startedAt: string };
}
const save = (client: APIRequestContext, id: string, lines: object[]) =>
  client.put(`${PATH}/${id}/lines`, { data: { lines } });
const apply = (client: APIRequestContext, id: string) => client.post(`${PATH}/${id}/apply`);
const cancel = (client: APIRequestContext, id: string, reason = "Se repite mañana") =>
  client.post(`${PATH}/${id}/cancel`, { data: { reason } });
const linesOf = async (client: APIRequestContext, id: string, query = "") =>
  (await (await client.get(`${PATH}/${id}/lines?${query}`)).json()).lines;

test("counts, shows the differences and applies them", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, main, from, nail, pipe } = stock;
  const response = await start(stock, owner, { note: "Fin de año" });
  expect(response.status()).toBe(201);
  const { count } = await response.json();
  expect(count).toEqual({
    id: expect.any(String),
    number: 1,
    status: "open",
    branchId: main.id,
    warehouse: { id: from.id, name: from.name },
    family: null,
    note: "Fin de año",
    startedAt: expect.any(String),
    startedBy: "user-owner",
    appliedAt: null,
    appliedBy: null,
    cancelledAt: null,
    cancelledBy: null,
    cancelReason: null,
    pending: 2,
    counted: 0,
    different: 0,
  });
  const { id } = count;
  expect(await errorOf(await apply(owner, id))).toEqual([409, "Todavía no contaste ningún producto."]);

  const saved = await save(owner, id, [{ productId: nail.id, quantity: "97" }]);
  expect(saved.status()).toBe(200);
  const line = {
    product: { id: nail.id, code: nail.code, sku: null, name: "Clavo", unit: expect.any(String) },
    countedQuantity: "97.0000",
    countedAt: expect.any(String),
    countedBy: "user-owner",
    expectedQuantity: "100.0000",
    difference: "-3.0000",
  };
  expect(await saved.json()).toEqual({ lines: [line] });
  // Nothing moved yet.
  expect(await stock.balance(nail.id, from.id)).toBe("100.0000");
  const uncounted = { countedQuantity: null, countedAt: null, countedBy: null, difference: null };
  const pending = { ...uncounted, product: { ...line.product, id: pipe.id, code: pipe.code, name: "Tubo" } };
  expect(await linesOf(owner, id)).toEqual([line, { ...pending, expectedQuantity: "10.5000" }]);
  expect(await linesOf(owner, id, "state=pending")).toHaveLength(1);
  expect(await linesOf(owner, id, "state=different")).toEqual([line]);
  expect(await linesOf(owner, id, "q=tubo&state=counted")).toEqual([]);

  const applied = await apply(owner, id);
  expect(applied.status()).toBe(200);
  expect((await applied.json()).count).toEqual({
    ...count,
    status: "applied",
    appliedAt: expect.any(String),
    appliedBy: "user-owner",
    pending: 0,
    counted: 1,
    different: 1,
  });
  expect(await stock.balance(nail.id, from.id)).toBe("97.0000");
  // What nobody counted stays as it was.
  expect(await stock.balance(pipe.id, from.id)).toBe("10.5000");
  expect((await stock.movements(nail.id, from.id)).at(-1)).toMatchObject({ reason: "count", sourceId: id });
  // Later sales do not change what it found.
  await stock.sell(nail.id, "1");
  expect(await linesOf(owner, id)).toEqual([line]);

  const closed = [409, "El conteo 1 ya fue aplicado."];
  expect(await errorOf(await apply(owner, id))).toEqual(closed);
  expect(await errorOf(await cancel(owner, id))).toEqual(closed);
  expect(await errorOf(await save(owner, id, [{ productId: nail.id, quantity: "1" }]))).toEqual(closed);
  const { entries } = await (await owner.get(`/api/v1/audit-log?entityId=${id}`)).json();
  expect(entries.map((entry: { action: string }) => entry.action)).toEqual([
    "stock_count.applied",
    "stock_count.counted",
    "stock_count.started",
  ]);
  expect(entries[1]).toMatchObject({ before: { lines: [] }, after: { lines: [`${nail.code}: 97`] } });
});

test("sales made during the count do not distort its result", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, nail } = stock;
  // 100 in the system, 98 on the shelf: 2 are missing, whatever is sold meanwhile.
  const { id } = await started(stock);
  await stock.sell(nail.id, "10");
  const [line] = (await (await save(owner, id, [{ productId: nail.id, quantity: "88" }])).json()).lines;
  expect(line).toMatchObject({ expectedQuantity: "90.0000", difference: "-2.0000" });
  await stock.sell(nail.id, "5");
  await stock.buy(nail.id, "20");
  // Sold offline before it was counted, and it arrives now: those were no longer on the shelf.
  await stock.sell(nail.id, "1", new Date(Date.parse(line.countedAt) - 1));
  const [later] = await linesOf(owner, id, "state=counted");
  expect(later).toMatchObject({ expectedQuantity: "89.0000", difference: "-1.0000" });
  expect((await apply(owner, id)).status()).toBe(200);
  // On the shelf: 88 when counted, minus 5, plus 20.
  expect(await stock.balance(nail.id, from.id)).toBe("103.0000");
});

test("what was written on paper is compared with the stock of that moment", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, nail } = stock;
  const { id, startedAt } = await started(stock);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const countedAt = new Date().toISOString();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await stock.sell(nail.id, "10");
  const response = await save(owner, id, [{ productId: nail.id, quantity: "100", countedAt }]);
  expect((await response.json()).lines).toMatchObject([
    { countedAt, expectedQuantity: "100.0000", difference: "0.0000" },
  ]);
  expect((await apply(owner, id)).status()).toBe(200);
  expect(await stock.balance(nail.id, from.id)).toBe("90.0000");
  expect((await stock.movements(nail.id, from.id)).map((row) => row.reason)).toEqual(["purchase", "sale"]);

  const next = await started(stock);
  const at = (time: number) => [{ productId: nail.id, quantity: "1", countedAt: new Date(time).toISOString() }];
  const early = [400, "La hora en que contaste no puede ser anterior al inicio del conteo."];
  expect(await errorOf(await save(owner, next.id, at(Date.parse(startedAt))))).toEqual(early);
  const future = [400, "La hora en que contaste no puede ser futura."];
  expect(await errorOf(await save(owner, next.id, at(Date.now() + 3_600_000)))).toEqual(future);
});

test("by family, and what is found out of place", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, nail, pipe } = stock;
  const family = (await (await post(owner, "product-families", { name: "Tuberías" })).json()).family;
  const elbow = await stock.add("Codo", { familyId: family.id });
  const old = await stock.add("Codo antiguo", { familyId: family.id });
  await owner.patch(`/api/v1/products/${old.id}`, { data: { active: false } });
  const count = await started(stock, { familyId: family.id });
  expect(count).toMatchObject({ family: { id: family.id, name: "Tuberías" }, pending: 1 });
  const names = async (query = "") =>
    (await linesOf(owner, count.id, query)).map((row: { product: { name: string } }) => row.product.name);
  expect(await names()).toEqual(["Codo"]);
  // The deactivated one only while something of it is left.
  const left = { warehouseId: from.id, reason: "Apareció", lines: [{ productId: old.id, quantity: "2" }] };
  expect((await post(owner, "stock-adjustments", left)).status()).toBe(201);
  expect(await names()).toEqual(["Codo", "Codo antiguo"]);
  const found = [
    { productId: elbow.id, quantity: "4" },
    { productId: pipe.id, quantity: "10.5" },
  ];
  expect((await save(owner, count.id, found)).status()).toBe(200);
  expect(await names()).toEqual(["Codo", "Codo antiguo", "Tubo"]);

  // Another count at the same time, but never of the same goods.
  const other = await started(stock);
  expect(await errorOf(await save(owner, other.id, [found[0] ?? {}]))).toEqual([
    409,
    "Uno de estos productos ya está en otro conteo abierto de este almacén.",
  ]);
  expect((await save(owner, other.id, [{ productId: nail.id, quantity: "100" }])).status()).toBe(200);
  // Cleared, it is free again.
  expect((await save(owner, count.id, [{ productId: pipe.id, quantity: null }])).status()).toBe(200);
  expect(await names("state=counted")).toEqual(["Codo"]);
  expect((await save(owner, other.id, [{ productId: pipe.id, quantity: "10" }])).status()).toBe(200);
  expect((await apply(owner, count.id)).status()).toBe(200);
  expect((await apply(owner, other.id)).status()).toBe(200);
  expect([await stock.balance(elbow.id, from.id), await stock.balance(pipe.id, from.id)]).toEqual([
    "4.0000",
    "10.0000",
  ]);
  const unknown = await start(stock, owner, { familyId: randomUUID() });
  expect(unknown.status()).toBe(404);
});

test("a cancelled one moves nothing and frees its products", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, nail } = stock;
  const { id } = await started(stock);
  await save(owner, id, [{ productId: nail.id, quantity: "1" }]);
  expect((await owner.post(`${PATH}/${id}/cancel`, { data: {} })).status()).toBe(400);
  const response = await cancel(owner, id);
  expect((await response.json()).count).toMatchObject({ status: "cancelled", cancelReason: "Se repite mañana" });
  expect(await errorOf(await apply(owner, id))).toEqual([409, "El conteo 1 ya fue anulado."]);
  expect(await stock.balance(nail.id, from.id)).toBe("100.0000");
  const next = await started(stock);
  expect((await save(owner, next.id, [{ productId: nail.id, quantity: "0" }])).status()).toBe(200);
  expect((await apply(owner, next.id)).status()).toBe(200);
  expect(await stock.balance(nail.id, from.id)).toBe("0.0000");
  const ids = async (query: string) =>
    (await (await owner.get(`${PATH}?${query}`)).json()).counts.map((row: { id: string }) => row.id);
  expect(await ids("")).toEqual([next.id, id]);
  expect(await ids("status=cancelled")).toEqual([id]);
});

test("only the warehouse and the owner count, in their branches", async ({ newClient, newBranchClient, request }) => {
  const stock = await createStock(newClient);
  const { tenantId, main, north, nail } = stock;
  const { id } = await started(stock);
  const line = [{ productId: nail.id, quantity: "1" }];
  for (const role of ["sales", "accountant"] as const) {
    const client = await newClient(tenantId, role);
    const responses = [
      await start(stock, client),
      await save(client, id, line),
      await apply(client, id),
      await cancel(client, id),
    ];
    expect(responses.map((response) => response.status())).toEqual([403, 403, 403, 403]);
    expect((await client.get(`${PATH}/${id}`)).status()).toBe(200);
  }
  const other = await newBranchClient(tenantId, [north.id], "warehouse");
  expect((await start(stock, other)).status()).toBe(403);
  expect((await other.get(`${PATH}?branchId=${main.id}`)).status()).toBe(403);
  const stranger = (await createStock(newClient)).owner;
  const notFound = [404, "Conteo no encontrado."];
  for (const client of [other, stranger]) {
    expect((await (await client.get(PATH)).json()).total).toBe(0);
    for (const response of [
      await client.get(`${PATH}/${id}`),
      await client.get(`${PATH}/${id}/lines`),
      await save(client, id, line),
      await apply(client, id),
      await cancel(client, id),
    ]) {
      expect(await errorOf(response)).toEqual(notFound);
    }
  }
  expect((await request.get(PATH)).status()).toBe(401);
  const mine = await newBranchClient(tenantId, [main.id], "warehouse");
  expect((await save(mine, id, line)).status()).toBe(200);
  expect((await apply(mine, id)).status()).toBe(200);
});

test("rejects invalid data", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, nail } = stock;
  const { id } = await started(stock);
  const line = { productId: nail.id, quantity: "1" };
  for (const lines of [
    [],
    [line, line],
    ...["-1", "1.00001", "", 1, undefined].map((quantity) => [{ ...line, quantity }]),
    [{ ...line, countedAt: "ayer" }],
  ]) {
    expect((await save(owner, id, lines)).status(), JSON.stringify(lines)).toBe(400);
  }
  const unknown = [404, "Producto no encontrado."];
  expect(await errorOf(await save(owner, id, [line, { ...line, productId: randomUUID() }]))).toEqual(unknown);
  expect((await owner.get(`${PATH}/x`)).status()).toBe(400);
  expect((await owner.get(`${PATH}/${id}/lines?state=x`)).status()).toBe(400);
  expect((await start(stock, owner, { warehouseId: randomUUID() })).status()).toBe(404);
  expect(await linesOf(owner, id, "state=counted")).toEqual([]);
});

test("several people count, sell and apply at once", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, nail, pipe } = stock;
  const { id } = await started(stock);
  const counted = (productId: string, quantity: string) => save(owner, id, [{ productId, quantity }]);
  const saves = await Promise.all([
    counted(nail.id, "95"),
    counted(pipe.id, "10"),
    counted(nail.id, "95"),
    stock.sell(pipe.id, "1").then(() => counted(nail.id, "95")),
  ]);
  expect(saves.map((response) => response.status())).toEqual([200, 200, 200, 200]);
  const [first, second] = await Promise.all([
    apply(owner, id),
    apply(owner, id),
    ...Array.from({ length: 5 }, () => stock.sell(nail.id, "1")),
  ]);
  expect([(first as Awaited<ReturnType<typeof apply>>).status(), second.status()].sort()).toEqual([200, 409]);
  expect(await stock.balance(nail.id, from.id)).toBe("90.0000");
});
