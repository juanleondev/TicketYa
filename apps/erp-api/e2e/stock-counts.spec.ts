import { randomUUID } from "node:crypto";
import { type APIRequestContext, errorOf, expect, test } from "./helpers";
import { setUp } from "./purchase-setup";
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
const save = (client: APIRequestContext, id: string, lines: object[], key: string = randomUUID()) =>
  client.put(`${PATH}/${id}/lines`, { data: { lines }, headers: { "Idempotency-Key": key } });
const apply = (client: APIRequestContext, id: string) => client.post(`${PATH}/${id}/apply`);
const cancel = (client: APIRequestContext, id: string, reason = "Se repite mañana") =>
  client.post(`${PATH}/${id}/cancel`, { data: { reason } });
const linesOf = async (client: APIRequestContext, id: string, query = "") =>
  (await (await client.get(`${PATH}/${id}/lines?${query}`)).json()).lines;

test("does not replace what someone else counted without having seen it", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, nail, pipe } = stock;
  const { id } = await started(stock);
  const line = (quantity: string | null, replaces?: string | null) => ({ productId: nail.id, quantity, replaces });
  const quantities = async () =>
    (await linesOf(owner, id, "state=counted")).map((row: { countedQuantity: string }) => row.countedQuantity);
  expect((await save(owner, id, [line("12", null)])).status()).toBe(200);
  const seen = '"Clavo" ya se contó: 12. Revísalo y guarda de nuevo para reemplazarlo.';
  // Nothing of it is saved.
  const both = [{ productId: pipe.id, quantity: "1", replaces: null }, line("5", null)];
  expect(await errorOf(await save(owner, id, both))).toEqual([412, seen]);
  expect(await errorOf(await save(owner, id, [line("5", "11")]))).toEqual([412, seen]);
  expect(await quantities()).toEqual(["12.0000"]);
  expect((await save(owner, id, [line("5", "12")])).status()).toBe(200);
  expect((await save(owner, id, [line(null, "5.0000")])).status()).toBe(200);
  expect(await quantities()).toEqual([]);
  expect((await save(owner, id, [line("7", "5")])).status()).toBe(412);
  expect((await save(owner, id, [line("7", null)])).status()).toBe(200);
});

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
  const key = randomUUID();
  const counted = [{ productId: nail.id, quantity: "88" }];
  const [line] = (await (await save(owner, id, counted, key)).json()).lines;
  expect(line).toMatchObject({ expectedQuantity: "90.0000", difference: "-2.0000" });
  await stock.sell(nail.id, "5");
  // The answer was lost: it does not count again.
  expect((await (await save(owner, id, counted, key)).json()).lines).toEqual([line]);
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
  expect(await errorOf(await save(owner, next.id, at(Date.parse(startedAt) - 3_600_000)))).toEqual(early);
  const future = [400, "La hora en que contaste no puede ser futura."];
  expect(await errorOf(await save(owner, next.id, at(Date.now() + 3_600_000)))).toEqual(future);
});

test("a difference is corrected only once", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, nail } = stock;
  // 100 in the system, 95 on the shelf, and two people with a count each.
  const [first, second] = [await started(stock), await started(stock)];
  await new Promise((resolve) => setTimeout(resolve, 20));
  const countedAt = new Date().toISOString();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect((await save(owner, second.id, [{ productId: nail.id, quantity: "95" }])).status()).toBe(200);
  const adjustment = { warehouseId: from.id, reason: "Faltan", lines: [{ productId: nail.id, quantity: "-5" }] };
  expect(await errorOf(await post(owner, "stock-adjustments", adjustment))).toEqual([
    409,
    `"Clavo" ya está contado en el conteo ${second.number}. Aplícalo o anúlalo primero.`,
  ]);
  expect((await apply(owner, second.id)).status()).toBe(200);
  const paper = [{ productId: nail.id, quantity: "97", countedAt }];
  expect(await errorOf(await save(owner, first.id, paper))).toEqual([
    409,
    `El conteo ${second.number} contó "Clavo" después de esa hora. Cuéntalo de nuevo.`,
  ]);
  expect((await cancel(owner, first.id)).status()).toBe(200);
  expect(await stock.balance(nail.id, from.id)).toBe("95.0000");

  // Adjusted after it was counted, before typing it.
  const third = await started(stock);
  expect((await post(owner, "stock-adjustments", adjustment)).status()).toBe(201);
  const late = [{ productId: nail.id, quantity: "90", countedAt: third.startedAt }];
  expect(await errorOf(await save(owner, third.id, late))).toEqual([
    409,
    'Después de esa hora se registró un ingreso, devolución o ajuste de "Clavo". Cuéntalo de nuevo.',
  ]);
  expect((await save(owner, third.id, [{ productId: nail.id, quantity: "90" }])).status()).toBe(200);
});

test("a register with a wrong clock or offline takes nothing out twice", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, nail } = stock;
  const { id } = await started(stock);
  const minutes = (count: number) => new Date(Date.now() + count * 60_000);
  // Its clock runs ahead, but the ERP had the sale before the count.
  await stock.sell(nail.id, "1", minutes(10));
  const [line] = (await (await save(owner, id, [{ productId: nail.id, quantity: "97" }])).json()).lines;
  expect(line).toMatchObject({ expectedQuantity: "99.0000", difference: "-2.0000" });
  expect((await apply(owner, id)).status()).toBe(200);
  // Those 2 were sold before, by a register without Internet.
  const { shortages } = await stock.sell(nail.id, "2", minutes(-30));
  expect(shortages).toEqual([]);
  expect(await stock.balance(nail.id, from.id)).toBe("97.0000");
  const rows = await stock.movements(nail.id, from.id);
  expect(rows.map(({ reason, quantity }) => [reason, Number(quantity)])).toEqual([
    ["purchase", 100],
    ["sale", -1],
    ["count", -2],
    ["sale", -2],
    ["count", 2],
  ]);
  expect(rows.at(-1)).toMatchObject({ sourceType: "stock_count", sourceId: id, balance: "97.0000" });
  // After the count, as always, also when it arrives late.
  await stock.sell(nail.id, "1", new Date(Date.parse(line.countedAt) + 1));
  expect(await stock.balance(nail.id, from.id)).toBe("96.0000");
  // A second count does not give them back again.
  const next = await started(stock);
  await save(owner, next.id, [{ productId: nail.id, quantity: "96" }]);
  await apply(owner, next.id);
  await stock.sell(nail.id, "3", minutes(-30));
  expect(await stock.balance(nail.id, from.id)).toBe("96.0000");
});

test("a transfer on the road while its goods are counted", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, to, nail } = stock;
  const send = async () => {
    const lines = [{ productId: nail.id, quantity: "10" }];
    const response = await post(owner, "stock-transfers", { fromWarehouseId: from.id, toWarehouseId: to.id, lines });
    return (await response.json()).transfer as { id: string; lines: { id: string }[] };
  };
  const count = async (warehouseId: string, quantity: string) => {
    const { id, number } = await started(stock, { warehouseId });
    expect((await save(owner, id, [{ productId: nail.id, quantity }])).status()).toBe(200);
    expect((await apply(owner, id)).status()).toBe(200);
    return number;
  };
  const act = (id: string, action: string, data: object) =>
    owner.post(`/api/v1/stock-transfers/${id}/${action}`, { data });
  const asks = (number: number) => [
    409,
    `"Clavo" se contó en el conteo ${number} por esas fechas. Indica si ese conteo ya incluía este movimiento.`,
  ];
  // The truck never left: the 100 are still there.
  const stayed = await send();
  const first = await count(from.id, "100");
  expect(await errorOf(await act(stayed.id, "cancel", { reason: "No salió" }))).toEqual(asks(first));
  expect((await act(stayed.id, "cancel", { reason: "No salió", countedProductIds: [nail.id] })).status()).toBe(200);
  expect(await stock.balance(nail.id, from.id)).toBe("100.0000");
  // It left, and it came back after the count.
  const back = await send();
  await count(from.id, "90");
  expect((await act(back.id, "cancel", { reason: "Regresó", countedProductIds: [] })).status()).toBe(200);
  expect(await stock.balance(nail.id, from.id)).toBe("100.0000");
  // On the shelf before anyone received it here. Two were lost on the way.
  const { id, lines } = await send();
  const second = await count(to.id, "8");
  const arrived: Record<string, unknown> = { lines: [{ id: lines[0]?.id, receivedQuantity: "8" }], note: "Faltan 2" };
  const refused = await act(id, "receive", arrived);
  expect(await errorOf(refused)).toEqual(asks(second));
  const { countsSeen, countedProducts } = await refused.json();
  expect(countedProducts).toEqual([
    { id: nail.id, code: nail.code, name: "Clavo", countNumber: second, countedAt: expect.any(String) },
  ]);
  // Counted again while they were asking: the answer was about the other count.
  const third = await count(to.id, "8");
  const late = await act(id, "receive", { ...arrived, countedProductIds: [], countsSeen });
  expect(await errorOf(late)).toEqual(asks(third));
  arrived.countsSeen = (await late.json()).countsSeen;
  expect((await act(id, "receive", { ...arrived, countedProductIds: [nail.id] })).status()).toBe(200);
  expect([await stock.balance(nail.id, from.id), await stock.balance(nail.id, to.id)]).toEqual(["90.0000", "8.0000"]);
});

test("goods that one count did not see and the next one did", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, to, nail } = stock;
  const send = async () => {
    const lines = [{ productId: nail.id, quantity: "10" }];
    const response = await post(owner, "stock-transfers", { fromWarehouseId: from.id, toWarehouseId: to.id, lines });
    return (await response.json()).transfer as { id: string; lines: { id: string }[] };
  };
  const count = async (quantity: string) => {
    const { id, number } = await started(stock, { warehouseId: to.id });
    expect((await save(owner, id, [{ productId: nail.id, quantity }])).status()).toBe(200);
    return { id, number };
  };
  const receive = ({ id, lines }: Awaited<ReturnType<typeof send>>, answer: object) =>
    owner.post(`/api/v1/stock-transfers/${id}/receive`, {
      data: { lines: lines.map((line) => ({ id: line.id, receivedQuantity: "10" })), ...answer },
    });
  const cancel = (id: string) => owner.post(`/api/v1/stock-counts/${id}/cancel`, { data: { reason: "Otro día" } });
  const seenIn = (...counts: { number: number }[]) => ({
    seenIn: counts.map(({ number }) => ({ productId: nail.id, countNumber: number })),
  });
  /** Asks first, as the screen does. */
  const answer = async (transfer: Awaited<ReturnType<typeof send>>, ...counts: { number: number }[]) => {
    const { countsSeen } = await (await receive(transfer, {})).json();
    return receive(transfer, { ...seenIn(...counts), countsSeen });
  };

  // Counted before it arrived, and again with it on the shelf.
  const first = await send();
  const empty = await count("0");
  expect((await apply(owner, empty.id)).status()).toBe(200);
  const full = await count("10");
  // Which one saw it, not only that one did.
  const refused = await receive(first, { countedProductIds: [nail.id] });
  expect(refused.status()).toBe(409);
  const { error, countedProducts, countsSeen } = await refused.json();
  expect(error).toContain(`en los conteos ${empty.number} y ${full.number} por esas fechas`);
  // Without saying which question it answers, it may be about others.
  expect((await receive(first, seenIn(full))).status()).toBe(409);
  expect(countedProducts.map((row: { countNumber: number }) => row.countNumber)).toEqual([empty.number, full.number]);
  expect((await receive(first, { ...seenIn(full), countsSeen })).status()).toBe(200);
  expect(await stock.balance(nail.id, to.id)).toBe("10.0000");
  expect((await cancel(full.id)).status()).toBe(200);
  expect(await stock.balance(nail.id, to.id)).toBe("10.0000");

  // Both saw the second transfer. The difference of the first count was that transfer.
  const second = await send();
  const one = await count("20");
  expect((await apply(owner, one.id)).status()).toBe(200);
  const again = await count("20");
  expect((await answer(second, one, again)).status()).toBe(200);
  expect(await stock.balance(nail.id, to.id)).toBe("20.0000");
  expect((await apply(owner, again.id)).status()).toBe(200);
  expect(await stock.balance(nail.id, to.id)).toBe("20.0000");

  // Neither saw the third.
  const third = await send();
  const before = await count("20");
  expect((await apply(owner, before.id)).status()).toBe(200);
  const after = await count("20");
  expect((await answer(third)).status()).toBe(200);
  expect((await apply(owner, after.id)).status()).toBe(200);
  expect(await stock.balance(nail.id, to.id)).toBe("30.0000");
});

test("a purchase between two counts of its day", async ({ newClient }) => {
  const { owner, here, nail, purchase, buy, stockOf } = await setUp(newClient);
  const stock = { owner, from: { id: here } } as Stock;
  const count = async (quantity: string) => {
    const { id, number } = await started(stock);
    expect((await save(owner, id, [{ productId: nail.id, quantity }])).status()).toBe(200);
    return { id, number };
  };
  const empty = await count("0");
  expect((await apply(owner, empty.id)).status()).toBe(200);
  const full = await count("10");
  const { countsSeen } = await (await post(owner, "purchases", purchase())).json();
  await buy({ seenIn: [{ productId: nail.id, countNumber: full.number }], countsSeen });
  expect(await stockOf(nail.id)).toBe("10.0000");
  expect((await apply(owner, full.id)).status()).toBe(200);
  expect(await stockOf(nail.id)).toBe("10.0000");
});

test("a transfer that arrives in the middle of a count", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, to, nail, pipe } = stock;
  const sent = [nail, pipe].map(({ id }) => ({ productId: id, quantity: "10" }));
  const ends = { fromWarehouseId: from.id, toWarehouseId: to.id };
  const { transfer } = await (await post(owner, "stock-transfers", { ...ends, lines: sent })).json();
  const { id } = await started(stock, { warehouseId: to.id });
  await save(owner, id, [{ productId: nail.id, quantity: "0" }]);
  await save(owner, id, [{ productId: pipe.id, quantity: "10" }]);
  await apply(owner, id);
  const lines = transfer.lines.map((line: { id: string }) => ({ id: line.id, receivedQuantity: "10" }));
  const receive = { lines, countedProductIds: [pipe.id] };
  expect((await owner.post(`/api/v1/stock-transfers/${transfer.id}/receive`, { data: receive })).status()).toBe(200);
  expect([await stock.balance(nail.id, to.id), await stock.balance(pipe.id, to.id)]).toEqual(["10.0000", "10.0000"]);
});

test("a purchase on the day its goods were counted", async ({ newClient }) => {
  const { owner, here, nail, purchase, buy, cancel, stockOf } = await setUp(newClient);
  const stock = { owner, from: { id: here } } as Stock;
  const count = async (quantity: string) => {
    const { id } = await started(stock);
    expect((await save(owner, id, [{ productId: nail.id, quantity }])).status()).toBe(200);
    expect((await apply(owner, id)).status()).toBe(200);
  };
  // The goods were on the shelf before anyone typed their purchase.
  await count("10");
  const response = await post(owner, "purchases", purchase());
  expect(await errorOf(response)).toEqual([
    409,
    '"Clavo" se contó en el conteo 1 por esas fechas. Indica si ese conteo ya incluía este movimiento.',
  ]);
  const first = await buy({ countedProductIds: [nail.id] });
  expect(await stockOf(nail.id)).toBe("10.0000");
  // It had a mistake: voided and typed again, the goods are still there.
  expect((await cancel(first.id)).status()).toBe(200);
  expect(await stockOf(nail.id)).toBe("10.0000");
  await buy({ countedProductIds: [nail.id] });
  expect(await stockOf(nail.id)).toBe("10.0000");
  // These came after the count.
  const later = await buy({ countedProductIds: [] });
  expect(await stockOf(nail.id)).toBe("20.0000");
  expect((await cancel(later.id)).status()).toBe(200);
  expect(await stockOf(nail.id)).toBe("10.0000");
  // Bought, counted, and only then voided.
  const counted = await buy({ countedProductIds: [] });
  await count("20");
  expect((await cancel(counted.id)).status()).toBe(200);
  expect(await stockOf(nail.id)).toBe("20.0000");

  // On paper, before the purchase was typed.
  const { id, startedAt } = await started(stock);
  await buy({ countedProductIds: [] });
  expect(await errorOf(await save(owner, id, [{ productId: nail.id, quantity: "30", countedAt: startedAt }]))).toEqual([
    409,
    'Después de esa hora se registró un ingreso, devolución o ajuste de "Clavo". Cuéntalo de nuevo.',
  ]);
});

test("late sales while it is applied", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, nail } = stock;
  const before = new Date(Date.now() - 60_000);
  const { id } = await started(stock);
  await save(owner, id, [{ productId: nail.id, quantity: "90" }]);
  const [applied] = await Promise.all([
    apply(owner, id),
    ...Array.from({ length: 10 }, () => stock.sell(nail.id, "1", before)),
  ]);
  expect((applied as Awaited<ReturnType<typeof apply>>).status()).toBe(200);
  expect(await stock.balance(nail.id, from.id)).toBe("90.0000");
});

test("neither services nor deleted products, unless something of them is left", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, nail, pipe } = stock;
  const service = await post(owner, "units", { name: "Servicio", sunatCode: "ZZ" });
  expect(service.status(), await service.text()).toBe(201);
  const cut = await stock.add("Corte", { unitId: (await service.json()).unit.id });
  const [sold, gone] = [await stock.add("Balde"), await stock.add("Brocha")];
  for (const { id } of [sold, gone]) expect((await owner.delete(`/api/v1/products/${id}`)).status()).toBe(200);
  await stock.sell(sold.id, "1");
  const count = await started(stock);
  const names = (await linesOf(owner, count.id)).map((row: { product: { name: string } }) => row.product.name);
  expect(names).toEqual(["Balde", "Clavo", "Tubo"]);
  const adjust = (productId: string) =>
    post(owner, "stock-adjustments", { warehouseId: from.id, reason: "Error", lines: [{ productId, quantity: "1" }] });
  const refused = [409, '"Corte" es un servicio: no tiene stock.'];
  expect(await errorOf(await adjust(cut.id))).toEqual(refused);
  expect(await errorOf(await save(owner, count.id, [{ productId: cut.id, quantity: "7" }]))).toEqual(refused);
  const unknown = [404, "Producto no encontrado."];
  expect(await errorOf(await adjust(gone.id))).toEqual(unknown);
  expect(await errorOf(await save(owner, count.id, [{ productId: gone.id, quantity: "1" }]))).toEqual(unknown);
  const zero = [sold, nail, pipe].map(({ id }) => ({ productId: id, quantity: "0" }));
  expect((await save(owner, count.id, zero)).status()).toBe(200);
  expect((await (await owner.get(`${PATH}/${count.id}`)).json()).count.pending).toBe(0);
  // It cannot be closed while someone counts it.
  const close = () => owner.patch(`/api/v1/warehouses/${from.id}`, { data: { active: false } });
  expect((await close()).status()).toBe(409);
  expect((await apply(owner, count.id)).status()).toBe(200);
  expect(await stock.balance(sold.id, from.id)).toBe("0.0000");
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
    `"Codo" ya está en el conteo ${count.number}, que sigue abierto.`,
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

test("imports the rows of an Excel file, all or none", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, tenantId, from, nail, pipe } = stock;
  const elbow = await stock.add("Codo", { sku: "COD-1", barcode: "7750000000017", previousCode: "A-77" });
  const tricky = await stock.add("Cinta", { sku: String(Number(pipe.code)) });
  const { id } = await started(stock);
  const send = (client: APIRequestContext, rows: object[], key?: string) =>
    post(client, `stock-counts/${id}/import`, { rows }, key);
  const again = async (row: object) => (await send(owner, [row])).json();
  const wrong = await send(owner, [
    { code: nail.code, quantity: "90" },
    { code: "no-existe", quantity: "1" },
    { code: String(Number(nail.code)), quantity: "5" },
    { code: String(Number(pipe.code)), quantity: "1" },
  ]);
  expect(wrong.status()).toBe(200);
  expect(await wrong.json()).toEqual({
    saved: 0,
    problems: [
      { row: 1, code: "no-existe", problem: "unknown" },
      { row: 2, code: String(Number(nail.code)), problem: "repeated" },
      { row: 3, code: String(Number(pipe.code)), problem: "ambiguous" },
    ],
  });
  expect(await linesOf(owner, id, "state=counted")).toEqual([]);

  // Its internal code without zeros is the commercial code of another one: once that one is off, it is clear.
  await owner.patch(`/api/v1/products/${tricky.id}`, { data: { active: false } });
  const rows = [
    { code: String(Number(nail.code)), quantity: "90" },
    { code: " cod-1 ", quantity: "4" },
    { code: String(Number(pipe.code)), quantity: "10.5" },
  ];
  const key = randomUUID();
  for (const _ of [1, 2]) {
    const response = await send(owner, rows, key);
    expect(await response.json()).toEqual({ saved: 3, problems: [] });
  }
  // What someone already counted is only replaced on purpose.
  const barcode = { code: "7750000000017", quantity: "5" };
  expect(await (await send(owner, [barcode])).json()).toEqual({
    saved: 0,
    problems: [{ row: 0, code: barcode.code, problem: "already_counted", counted: "4.0000" }],
  });
  expect((await again({ ...barcode, replaces: "4" })).saved).toBe(1);
  // Someone else counted it since it was shown.
  expect((await again({ code: "a-77", quantity: "6", replaces: "4" })).problems).toMatchObject([{ counted: "5.0000" }]);
  expect((await again({ code: "a-77", quantity: "6", replaces: "5" })).saved).toBe(1);
  // What came in after counting may have been there already: every one of them is said.
  const old = new Date().toISOString();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await stock.buy(nail.id, "1");
  await stock.buy(pipe.id, "1");
  const late = [
    { code: nail.code, quantity: "88", replaces: "90" },
    { code: "a-77", quantity: "7", replaces: "6" },
    { code: pipe.code, quantity: "9", replaces: "10.5" },
  ];
  const refused = await post(owner, `stock-counts/${id}/import`, { rows: late, countedAt: old, codeType: "any" });
  expect(
    (await refused.json()).problems.map((row: { row: number; problem: string }) => [row.row, row.problem]),
  ).toEqual([
    [0, "count_again"],
    [2, "count_again"],
  ]);
  // The same quantity keeps its time.
  const timeOf = async () => (await linesOf(owner, id, "q=COD-1"))[0].countedAt;
  const time = await timeOf();
  expect(await again({ code: "a-77", quantity: "6.0" })).toEqual({ saved: 0, problems: [] });
  expect(await timeOf()).toBe(time);
  expect((await apply(owner, id)).status()).toBe(200);
  const left = [nail, elbow, pipe].map((product) => stock.balance(product.id, from.id));
  // With what was bought after counting them.
  expect(await Promise.all(left)).toEqual(["91.0000", "6.0000", "11.5000"]);

  expect(await errorOf(await send(owner, rows))).toEqual([409, "El conteo 1 ya fue aplicado."]);
  expect((await send(await newClient(tenantId, "sales"), rows)).status()).toBe(403);
  expect((await send((await createStock(newClient)).owner, rows)).status()).toBe(404);
  for (const bad of [[], [{ code: "", quantity: "1" }], [{ code: "1", quantity: "-1" }]]) {
    expect((await send(owner, bad)).status()).toBe(400);
  }
});

test("an imported code is never saved on another product", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, nail, pipe } = stock;
  const { unit } = await (await post(owner, "units", { name: "Servicio", sunatCode: "ZZ" })).json();
  await stock.add("Corte", { sku: "CORTE", unitId: unit.id });
  const old = await stock.add("Llave antigua", { sku: "LLA-1" });
  await stock.buy(old.id, "5");
  await owner.patch(`/api/v1/products/${old.id}`, { data: { active: false } });
  const key = await stock.add("Llave", { sku: "LLA-1", previousCode: String(Number(nail.code)) });
  const hash = await stock.add("Rara", { sku: `#${Number(pipe.code)}` });
  const gone = await stock.add("Balde");
  await owner.delete(`/api/v1/products/${gone.id}`);
  await stock.sell(gone.id, "1");
  const { id } = await started(stock);
  const other = await started(stock);
  await save(owner, other.id, [{ productId: hash.id, quantity: "1" }]);
  const send = async (codes: string[], more: object = {}) => {
    const rows = codes.map((code) => ({ code, quantity: "1" }));
    return (await post(owner, `stock-counts/${id}/import`, { rows, ...more })).json();
  };
  const { problems } = await send([
    "LLA-1",
    `0000000${nail.code}`,
    "CORTE",
    `#${Number(pipe.code)}`,
    String(Number(nail.code)),
  ]);
  expect(problems.map((row: { problem: string }) => row.problem)).toEqual([
    "ambiguous",
    "unknown",
    "service",
    "in_another_count",
    "ambiguous",
  ]);
  // Saying which kind of code they are, it is clear.
  const number = [String(Number(nail.code))];
  expect(await send(number, { codeType: "previous" })).toEqual({ saved: 1, problems: [] });
  expect(await send([...number, pipe.code, gone.code], { codeType: "internal" })).toEqual({ saved: 3, problems: [] });
  const names = (await linesOf(owner, id, "state=counted")).map((row: { product: { id: string } }) => row.product.id);
  expect(names.sort()).toEqual([key.id, nail.id, pipe.id, gone.id].sort());
  // Nothing of the old one is left: its replacement is the only one it can be.
  const zero = { warehouseId: from.id, reason: "Se vendió", lines: [{ productId: old.id, quantity: "-5" }] };
  expect((await post(owner, "stock-adjustments", zero)).status()).toBe(201);
  // As Excel may have it: with a space that does not break and one nobody sees.
  expect(await send(["\u00a0lla-1\u200b"])).toEqual({ saved: 0, problems: [] });
});

test("imports more rows than fit in one part, all of the same moment", async ({ newClient }) => {
  test.setTimeout(60_000);
  const stock = await createStock(newClient);
  const { owner } = stock;
  const names = Array.from({ length: 510 }, (_, index) => `P-${index}`);
  for (let i = 0; i < names.length; i += 30) {
    await Promise.all(names.slice(i, i + 30).map((sku) => stock.add(sku, { sku })));
  }
  const { id } = await started(stock);
  const send = (rows: object[]) => post(owner, `stock-counts/${id}/import`, { rows });
  const response = await send(names.map((code) => ({ code, quantity: "1" })));
  expect(await response.json()).toEqual({ saved: 510, problems: [] });
  const [first, last] = [await linesOf(owner, id, "q=P-0"), await linesOf(owner, id, "q=P-509")];
  expect(first[0].countedAt).toBe(last[0].countedAt);
  expect((await (await owner.get(`${PATH}/${id}`)).json()).count.counted).toBe(510);
  const rows = Array.from({ length: 5000 }, (_, index) => ({ code: `X-${index}`, quantity: "1" }));
  expect((await (await send(rows)).json()).problems).toHaveLength(5000);
  expect((await send([...rows, { code: "X", quantity: "1" }])).status()).toBe(400);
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
