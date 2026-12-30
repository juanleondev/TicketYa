import { randomUUID } from "node:crypto";
import { type APIRequestContext, errorOf, expect, test } from "./helpers";
import { createStock, post } from "./stock";

const PATH = "/api/v1/stock-adjustments";
type Stock = Awaited<ReturnType<typeof createStock>>;
const adjust = ({ from }: Stock, client: APIRequestContext, lines: object[], more: object = {}, key?: string) =>
  post(client, "stock-adjustments", { warehouseId: from.id, reason: "Se mojó una caja", lines, ...more }, key);

test("adds and takes away with a reason, and stays recorded", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, main, from, nail, pipe } = stock;
  const response = await adjust(stock, owner, [
    { productId: nail.id, quantity: "-3" },
    { productId: pipe.id, quantity: "0.25" },
  ]);
  expect(response.status()).toBe(201);
  const { adjustment, shortages } = await response.json();
  expect(shortages).toEqual([]);
  const unit = expect.any(String);
  expect(adjustment).toEqual({
    id: expect.any(String),
    number: 1,
    branchId: main.id,
    warehouse: { id: from.id, name: from.name },
    reason: "Se mojó una caja",
    createdAt: expect.any(String),
    createdBy: "user-owner",
    lines: [
      { id: expect.any(String), product: { id: nail.id, code: nail.code, name: "Clavo", unit }, quantity: "-3.0000" },
      { id: expect.any(String), product: { id: pipe.id, code: pipe.code, name: "Tubo", unit }, quantity: "0.2500" },
    ],
  });
  expect([await stock.balance(nail.id, from.id), await stock.balance(pipe.id, from.id)]).toEqual([
    "97.0000",
    "10.7500",
  ]);
  expect((await stock.movements(nail.id, from.id)).at(-1)).toMatchObject({
    reason: "adjustment",
    sourceType: "adjustment",
    sourceId: adjustment.id,
  });
  // The kardex says its number.
  const { movements } = await (await owner.get(`/api/v1/stock/movements?productId=${nail.id}&pageSize=1`)).json();
  expect(movements[0].source.document).toEqual({ type: "adjustment", series: null, number: "1" });
  expect(await (await owner.get(`${PATH}/${adjustment.id}`)).json()).toEqual({ adjustment });
  const { lines: _, ...listed } = adjustment;
  expect(await (await owner.get(PATH)).json()).toEqual({ page: 1, pageSize: 50, total: 1, adjustments: [listed] });
  const { entries } = await (await owner.get(`/api/v1/audit-log?entityId=${adjustment.id}`)).json();
  expect(entries).toMatchObject([
    { action: "stock_adjustment.created", after: { lines: [`${nail.code}: -3`, `${pipe.code}: 0.25`] } },
  ]);
});

test("only the warehouse and the owner adjust, in their branches", async ({ newClient, newBranchClient, request }) => {
  const stock = await createStock(newClient);
  const { tenantId, main, north, nail } = stock;
  const line = [{ productId: nail.id, quantity: "-1" }];
  for (const role of ["sales", "accountant"] as const) {
    expect((await adjust(stock, await newClient(tenantId, role), line)).status()).toBe(403);
  }
  const mine = await newBranchClient(tenantId, [main.id], "warehouse");
  const other = await newBranchClient(tenantId, [north.id], "warehouse");
  expect(await errorOf(await adjust(stock, other, line))).toEqual([403, "No tienes acceso a esta sucursal."]);
  const { adjustment } = await (await adjust(stock, mine, line)).json();
  const stranger = (await createStock(newClient)).owner;
  for (const client of [other, stranger]) {
    expect(await errorOf(await client.get(`${PATH}/${adjustment.id}`))).toEqual([404, "Ajuste no encontrado."]);
    expect((await (await client.get(PATH)).json()).total).toBe(0);
  }
  expect((await other.get(`${PATH}?branchId=${main.id}`)).status()).toBe(403);
  const accountant = await newBranchClient(tenantId, [], "accountant");
  expect((await (await accountant.get(`${PATH}?branchId=${main.id}`)).json()).total).toBe(1);
  expect((await request.get(PATH)).status()).toBe(401);
});

test("rejects invalid data and moves nothing", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, nail } = stock;
  const line = { productId: nail.id, quantity: "-1" };
  for (const more of [{ reason: " " }, { reason: undefined }, { reason: "x".repeat(501) }, { warehouseId: "x" }]) {
    expect((await adjust(stock, owner, [line], more)).status(), JSON.stringify(more)).toBe(400);
  }
  for (const quantity of ["0", "-0", "1.00001", "+1", "", "--1", 1]) {
    expect((await adjust(stock, owner, [{ ...line, quantity }])).status(), String(quantity)).toBe(400);
  }
  for (const lines of [[], [line, line]]) expect((await adjust(stock, owner, lines)).status()).toBe(400);
  const product = { productId: randomUUID(), quantity: "1" };
  expect((await adjust(stock, owner, [line, product])).status()).toBe(404);
  expect((await adjust(stock, owner, [line], { warehouseId: randomUUID() })).status()).toBe(404);
  expect((await owner.post(PATH, { data: { warehouseId: from.id, reason: "x", lines: [line] } })).status()).toBe(400);
  expect((await owner.patch("/api/v1/company", { data: { allowNegativeStock: false } })).status()).toBe(200);
  expect((await adjust(stock, owner, [{ ...line, quantity: "-101" }])).status()).toBe(409);
  expect(await stock.balance(nail.id, from.id)).toBe("100.0000");
});

test("repeated and simultaneous ones", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, nail } = stock;
  const line = [{ productId: nail.id, quantity: "-1" }];
  const key = randomUUID();
  const first = await adjust(stock, owner, line, {}, key);
  expect(await (await adjust(stock, owner, line, {}, key)).json()).toEqual(await first.json());
  const many = await Promise.all(Array.from({ length: 8 }, () => adjust(stock, owner, line)));
  const numbers = await Promise.all(many.map(async (response) => (await response.json()).adjustment.number));
  expect(numbers.sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
  expect(await stock.balance(nail.id, from.id)).toBe("91.0000");
});

test("neither services nor deleted products, unless something of them is left", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from } = stock;
  const service = (await (await post(owner, "units", { name: "Servicio", sunatCode: "ZZ" })).json()).unit;
  const cut = await stock.add("Corte", { unitId: service.id });
  const [sold, gone] = [await stock.add("Balde"), await stock.add("Brocha")];
  for (const { id } of [sold, gone]) expect((await owner.delete(`/api/v1/products/${id}`)).status()).toBe(200);
  // A register sold it before it knew.
  await stock.sell(sold.id, "1");
  const adjust = (productId: string) =>
    post(owner, "stock-adjustments", { warehouseId: from.id, reason: "Error", lines: [{ productId, quantity: "1" }] });
  expect(await errorOf(await adjust(cut.id))).toEqual([409, '"Corte" es un servicio: no tiene stock.']);
  expect(await errorOf(await adjust(gone.id))).toEqual([404, "Producto no encontrado."]);
  expect((await adjust(sold.id)).status()).toBe(201);
  expect(await stock.balance(sold.id, from.id)).toBe("0.0000");
});
