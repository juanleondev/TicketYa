import { randomUUID } from "node:crypto";
import { toLimaDateString } from "@ticketya/shared";
import { type APIRequestContext, errorOf, expect, newTenantId, test } from "./helpers";
import { createStock, post } from "./stock";

const PATH = "/api/v1/stock-transfers";
type Stock = Awaited<ReturnType<typeof createStock>>;
interface Line {
  id: string;
  quantity: string;
}

const send = ({ from, to }: Stock, client: APIRequestContext, lines: object[], more: object = {}, key?: string) =>
  post(client, "stock-transfers", { fromWarehouseId: from.id, toWarehouseId: to.id, lines, ...more }, key);
const receive = (client: APIRequestContext, id: string, lines: [Line | undefined, string][], note?: string) =>
  post(client, `stock-transfers/${id}/receive`, {
    lines: lines.map(([line, receivedQuantity]) => ({ id: line?.id, receivedQuantity })),
    ...(note && { note }),
  });
const cancel = (client: APIRequestContext, id: string, reason = "El camión no salió") =>
  post(client, `stock-transfers/${id}/cancel`, { reason });
async function sent(stock: Stock, client: APIRequestContext, lines: object[]) {
  const response = await send(stock, client, lines);
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).transfer as { id: string; number: number; lines: Line[] };
}

test("someone of one branch sends, someone of the other receives, and the total never changes", async ({
  newClient,
  newBranchClient,
}) => {
  const stock = await createStock(newClient);
  const { tenantId, main, north, from, to, nail, pipe } = stock;
  const sender = await newBranchClient(tenantId, [main.id], "warehouse");
  const receiver = await newBranchClient(tenantId, [north.id], "warehouse");
  const lines = [
    { productId: nail.id, quantity: "30" },
    { productId: pipe.id, quantity: "0.5" },
  ];

  const response = await send(stock, sender, lines, { note: "Va con Luis" });
  expect(response.status()).toBe(201);
  const { transfer, shortages } = await response.json();
  expect(shortages).toEqual([]);
  const end = (branch: { id: string; name: string }, warehouse: { id: string; name: string }) => ({
    branch: { id: branch.id, name: branch.name },
    warehouse: { id: warehouse.id, name: warehouse.name },
  });
  expect(transfer).toEqual({
    id: expect.any(String),
    number: 1,
    status: "sent",
    from: end(main, from),
    to: end(north, to),
    note: "Va con Luis",
    guide: null,
    sentAt: expect.any(String),
    sentBy: "user-warehouse",
    receivedAt: null,
    receivedBy: null,
    receivedNote: null,
    hasDifferences: false,
    cancelledAt: null,
    cancelledBy: null,
    cancelReason: null,
    lines: [
      {
        id: expect.any(String),
        product: { id: nail.id, code: nail.code, name: "Clavo", unit: expect.any(String) },
        quantity: "30.0000",
        receivedQuantity: null,
      },
      {
        id: expect.any(String),
        product: { id: pipe.id, code: pipe.code, name: "Tubo", unit: expect.any(String) },
        quantity: "0.5000",
        receivedQuantity: null,
      },
    ],
  });
  // On the road: in neither of them.
  expect([await stock.balance(nail.id, from.id), await stock.balance(nail.id, to.id)]).toEqual(["70.0000", "0.0000"]);
  expect([await stock.total(nail.id), await stock.total(pipe.id)]).toEqual(["100.0000", "10.5000"]);

  // The cost goes with the goods, whatever was bought meanwhile.
  await stock.buy(nail.id, "1", to.id, "9");
  const [first, second] = transfer.lines;
  const received = await receive(receiver, transfer.id, [
    [first, "30"],
    [second, "0.5"],
  ]);
  expect(received.status()).toBe(200);
  expect((await received.json()).transfer).toEqual({
    ...transfer,
    status: "received",
    receivedAt: expect.any(String),
    receivedBy: "user-warehouse",
    lines: transfer.lines.map((line: Line) => ({ ...line, receivedQuantity: line.quantity })),
  });
  expect([await stock.balance(nail.id, from.id), await stock.balance(nail.id, to.id)]).toEqual(["70.0000", "31.0000"]);
  expect([await stock.total(nail.id), await stock.total(pipe.id)]).toEqual(["101.0000", "10.5000"]);
  const [out] = (await stock.movements(nail.id, from.id)).slice(-1);
  const into = (await stock.movements(nail.id, to.id)).slice(1);
  expect(into).toMatchObject([
    { reason: "transfer_in", quantity: "30.0000", sourceType: "transfer", sourceId: transfer.id, sourceLine: "1" },
  ]);
  expect(out).toMatchObject({ reason: "transfer_out", quantity: "-30.0000", sourceId: transfer.id });
  expect(into[0]?.unitCost).toBe(out?.unitCost);

  const audit = await (await stock.owner.get(`/api/v1/audit-log?entityId=${transfer.id}`)).json();
  expect(audit.entries).toMatchObject([
    {
      action: "stock_transfer.received",
      before: { status: "sent", lines: [`${nail.code}: 30`, `${pipe.code}: 0.5`] },
      after: { status: "received", lines: [`${nail.code}: 30`, `${pipe.code}: 0.5`] },
    },
    { action: "stock_transfer.sent", after: { number: 1, lines: [`${nail.code}: 30`, `${pipe.code}: 0.5`] } },
  ]);

  // It keeps the name the product had.
  await stock.owner.patch(`/api/v1/products/${nail.id}`, { data: { name: "Clavo de acero" } });
  const later = await (await receiver.get(`${PATH}/${transfer.id}`)).json();
  expect(later.transfer.lines[0].product.name).toBe("Clavo");
});

test("what arrives in another quantity stays recorded, as an adjustment of whoever receives", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, to, nail, pipe } = stock;
  const { id, lines } = await sent(stock, owner, [
    { productId: nail.id, quantity: "30" },
    { productId: pipe.id, quantity: "2" },
  ]);
  const [first, second] = lines;
  const noted = [400, "Llegó una cantidad distinta de la enviada: escribe qué pasó."];
  const arrived: [Line | undefined, string][] = [
    [first, "28.5"],
    [second, "3"],
  ];
  expect(await errorOf(await receive(owner, id, arrived))).toEqual(noted);
  expect(await stock.balance(nail.id, to.id)).toBe("0.0000");

  const response = await receive(owner, id, arrived, "Se rompió una caja");
  expect(response.status()).toBe(200);
  expect((await response.json()).transfer).toMatchObject({
    status: "received",
    hasDifferences: true,
    receivedNote: "Se rompió una caja",
    lines: [
      { quantity: "30.0000", receivedQuantity: "28.5000" },
      { quantity: "2.0000", receivedQuantity: "3.0000" },
    ],
  });
  expect(await stock.movements(nail.id, to.id)).toMatchObject([
    { reason: "transfer_in", quantity: "30.0000", balance: "30.0000" },
    { reason: "adjustment", quantity: "-1.5000", balance: "28.5000", sourceId: id, sourceLine: "1" },
  ]);
  expect([await stock.balance(pipe.id, from.id), await stock.balance(pipe.id, to.id)]).toEqual(["8.5000", "3.0000"]);

  // Nothing arrived at all.
  const lost = await sent(stock, owner, [{ productId: nail.id, quantity: "5" }]);
  expect((await receive(owner, lost.id, [[lost.lines[0], "0"]], "Se perdió")).status()).toBe(200);
  expect(await stock.balance(nail.id, to.id)).toBe("28.5000");

  await sent(stock, owner, [{ productId: nail.id, quantity: "1" }]);
  const list = await (await owner.get(`${PATH}?withDifferences=true`)).json();
  expect(list.transfers.map((row: { id: string }) => row.id)).toEqual([lost.id, id]);
});

test("one that never arrived is cancelled and goes back", async ({ newClient, newBranchClient }) => {
  const stock = await createStock(newClient);
  const { tenantId, main, north, from, nail } = stock;
  const sender = await newBranchClient(tenantId, [main.id], "warehouse");
  const receiver = await newBranchClient(tenantId, [north.id], "warehouse");
  const { id, lines } = await sent(stock, sender, [{ productId: nail.id, quantity: "30" }]);
  const other = [403, "No tienes acceso a esta sucursal."];
  expect(await errorOf(await cancel(receiver, id))).toEqual(other);
  expect(await errorOf(await receive(sender, id, [[lines[0], "30"]]))).toEqual(other);
  expect((await post(sender, `stock-transfers/${id}/cancel`, { reason: " " })).status()).toBe(400);

  const response = await cancel(sender, id);
  expect(response.status()).toBe(200);
  expect((await response.json()).transfer).toMatchObject({
    status: "cancelled",
    cancelReason: "El camión no salió",
    cancelledBy: "user-warehouse",
    cancelledAt: expect.any(String),
  });
  expect(await stock.balance(nail.id, from.id)).toBe("100.0000");
  expect(await stock.total(nail.id)).toBe("100.0000");
  expect(await stock.movements(nail.id, from.id)).toHaveLength(3);

  const cancelled = [409, "El traslado 1 ya fue anulado."];
  expect(await errorOf(await cancel(sender, id))).toEqual(cancelled);
  expect(await errorOf(await receive(receiver, id, [[lines[0], "30"]]))).toEqual(cancelled);
  const next = await sent(stock, sender, [{ productId: nail.id, quantity: "1" }]);
  expect(next.number).toBe(2);
  expect((await receive(receiver, next.id, [[next.lines[0], "1"]])).status()).toBe(200);
  expect(await errorOf(await cancel(sender, next.id))).toEqual([409, "El traslado 2 ya fue recibido."]);
});

test("each one is read by its two branches and nobody else", async ({ newClient, newBranchClient }) => {
  const stock = await createStock(newClient);
  const { tenantId, owner, main, north, nail, from } = stock;
  const south = (await (await post(owner, "branches", { name: "Sur", establishmentCode: "0002" })).json()).branch;
  const { id, lines } = await sent(stock, owner, [{ productId: nail.id, quantity: "1" }]);
  const ids = async (client: APIRequestContext, query = "") => {
    const body = await (await client.get(`${PATH}?${query}`)).json();
    expect(body.total).toBe(body.transfers.length);
    return body.transfers.map((row: { id: string }) => row.id);
  };
  for (const branch of [main, north]) {
    for (const role of ["sales", "warehouse"] as const) {
      const client = await newBranchClient(tenantId, [branch.id], role);
      expect(await ids(client)).toEqual([id]);
      expect((await client.get(`${PATH}/${id}`)).status()).toBe(200);
    }
  }
  expect(await ids(await newBranchClient(tenantId, [], "accountant"))).toEqual([id]);
  expect(await ids(owner, `branchId=${main.id}&direction=out`)).toEqual([id]);
  expect(await ids(owner, `branchId=${main.id}&direction=in`)).toEqual([]);
  expect(await ids(owner, `branchId=${north.id}&direction=in&status=sent`)).toEqual([id]);
  expect(await ids(owner, `branchId=${south.id}`)).toEqual([]);
  expect(await ids(owner, "status=received")).toEqual([]);

  const outsider = await newBranchClient(tenantId, [south.id], "warehouse");
  const stranger = (await createStock(newClient)).owner;
  const notFound = [404, "Traslado no encontrado."];
  expect(await ids(outsider)).toEqual([]);
  expect((await outsider.get(`${PATH}?branchId=${main.id}`)).status()).toBe(403);
  for (const client of [outsider, stranger]) {
    expect(await errorOf(await client.get(`${PATH}/${id}`))).toEqual(notFound);
    expect(await errorOf(await receive(client, id, [[lines[0], "1"]]))).toEqual(notFound);
    expect(await errorOf(await cancel(client, id))).toEqual(notFound);
  }
  // Nor take stock out of a branch that is not theirs, but they may send to any.
  const line = [{ productId: nail.id, quantity: "1" }];
  expect((await send(stock, outsider, line)).status()).toBe(403);
  const { warehouses } = await (await owner.get("/api/v1/warehouses")).json();
  const mine = warehouses.find((row: { branchId: string }) => row.branchId === south.id);
  const ends = { fromWarehouseId: mine.id, toWarehouseId: from.id };
  const short = await send(stock, outsider, line, ends);
  expect(short.status()).toBe(201);
  expect((await short.json()).shortages).toEqual([{ productId: nail.id, warehouseId: mine.id, balance: "-1.0000" }]);
});

test("only the warehouse and the owner write", async ({ newClient, request }) => {
  const stock = await createStock(newClient);
  const { id, lines } = await sent(stock, stock.owner, [{ productId: stock.nail.id, quantity: "1" }]);
  const line = [{ productId: stock.nail.id, quantity: "1" }];
  for (const role of ["sales", "accountant"] as const) {
    const client = await newClient(stock.tenantId, role);
    expect((await send(stock, client, line)).status()).toBe(403);
    expect((await receive(client, id, [[lines[0], "1"]])).status()).toBe(403);
    expect((await cancel(client, id)).status()).toBe(403);
  }
  expect((await request.get(PATH)).status()).toBe(401);
  const empty = await newClient(newTenantId(), "owner");
  expect((await send(stock, empty, line)).status()).toBe(404);
});

test("rejects invalid data", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, nail, pipe } = stock;
  const line = { productId: nail.id, quantity: "1" };
  const bad: object[][] = [
    [],
    [line, line],
    [line, { ...line, productId: nail.id.toUpperCase() }],
    ...["0", "0.0000", "-1", "1.00001", "1,5", "", "12345678901", 1].map((quantity) => [{ ...line, quantity }]),
    [{ ...line, unitCost: "1" }],
  ];
  for (const lines of bad) expect((await send(stock, owner, lines)).status(), JSON.stringify(lines)).toBe(400);
  expect(await errorOf(await send(stock, owner, [line], { toWarehouseId: from.id }))).toEqual([
    400,
    "Elige dos almacenes distintos.",
  ]);
  const warehouse = [404, "Almacén no encontrado."];
  const foreign = await createStock(newClient);
  for (const id of [randomUUID(), foreign.to.id]) {
    expect(await errorOf(await send(stock, owner, [line], { toWarehouseId: id }))).toEqual(warehouse);
    expect(await errorOf(await send(stock, owner, [line], { fromWarehouseId: id }))).toEqual(warehouse);
  }
  for (const productId of [randomUUID(), foreign.nail.id]) {
    const error = [404, "Producto no encontrado."];
    expect(await errorOf(await send(stock, owner, [line, { productId, quantity: "1" }]))).toEqual(error);
  }
  expect((await owner.post(PATH, { data: {} })).status()).toBe(400);
  expect((await owner.get(`${PATH}/x`)).status()).toBe(400);
  expect((await owner.get(`${PATH}?status=lost`)).status()).toBe(400);
  expect(await stock.balance(nail.id, from.id)).toBe("100.0000");

  const { id, lines } = await sent(stock, owner, [line, { productId: pipe.id, quantity: "1" }]);
  const [first, second] = lines;
  const incomplete = [400, "Indica cuánto llegó de cada producto del traslado."];
  const unknown = { id: randomUUID(), quantity: "1" };
  for (const arrived of [[first], [first, first], [first, unknown], [first, second, unknown]]) {
    const pairs = arrived.map((row): [Line | undefined, string] => [row, "1"]);
    expect(await errorOf(await receive(owner, id, pairs))).toEqual(incomplete);
  }
  const negative = await receive(owner, id, [
    [first, "-1"],
    [second, "1"],
  ]);
  expect(negative.status()).toBe(400);
});

test("a company that does not sell without stock does not send it either", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, to, nail } = stock;
  expect((await owner.patch("/api/v1/company", { data: { allowNegativeStock: false } })).status()).toBe(200);
  const response = await send(stock, owner, [{ productId: nail.id, quantity: "100.5" }]);
  expect(await errorOf(response)).toEqual([
    409,
    `No hay stock suficiente de "Clavo" en "${from.name}": hay 100 y necesitas 100.5.`,
  ]);
  const { id, lines } = await sent(stock, owner, [{ productId: nail.id, quantity: "100" }]);
  expect((await receive(owner, id, [[lines[0], "0"]], "No llegó")).status()).toBe(200);
  expect([await stock.balance(nail.id, from.id), await stock.balance(nail.id, to.id)]).toEqual(["0.0000", "0.0000"]);
});

test("neither end closes while there are goods on the road", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, north, to, nail } = stock;
  await stock.owner.post("/api/v1/branches", { data: { name: "Sur", establishmentCode: "0002" } });
  const spare = await post(owner, "warehouses", { branchId: north.id, name: "Depósito" });
  const { warehouse } = await spare.json();
  const response = await send(stock, owner, [{ productId: nail.id, quantity: "100" }], { toWarehouseId: warehouse.id });
  const { transfer } = await response.json();
  const close = async (path: string) => owner.patch(`/api/v1/${path}`, { data: { active: false } });
  const blocked = [409, "El traslado 1 sigue en camino. Recíbelo o anúlalo primero."];
  expect(await errorOf(await close(`warehouses/${warehouse.id}`))).toEqual(blocked);
  expect(await errorOf(await close(`branches/${north.id}`))).toEqual(blocked);
  expect((await receive(owner, transfer.id, [[transfer.lines[0], "0"]], "Se perdió")).status()).toBe(200);
  // Nor the one they left, even when nothing is left in it.
  await stock.buy(nail.id, "5", warehouse.id);
  const back = await send(stock, owner, [{ productId: nail.id, quantity: "5" }], { fromWarehouseId: warehouse.id });
  const second = (await back.json()).transfer;
  const again = [409, "El traslado 2 sigue en camino. Recíbelo o anúlalo primero."];
  expect(await errorOf(await close(`warehouses/${warehouse.id}`))).toEqual(again);
  expect((await receive(owner, second.id, [[second.lines[0], "5"]])).status()).toBe(200);
  expect((await close(`warehouses/${warehouse.id}`)).status()).toBe(200);
  const error = [409, 'El almacén "Depósito" está desactivado.'];
  const line = [{ productId: nail.id, quantity: "1" }];
  expect(await errorOf(await send(stock, owner, line, { toWarehouseId: warehouse.id }))).toEqual(error);
  expect((await send(stock, owner, line, { fromWarehouseId: warehouse.id, toWarehouseId: to.id })).status()).toBe(409);
});

test("what is left of a deactivated product can still be sent", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, nail } = stock;
  expect((await owner.patch(`/api/v1/products/${nail.id}`, { data: { active: false } })).status()).toBe(200);
  const { id, lines } = await sent(stock, owner, [{ productId: nail.id, quantity: "1" }]);
  expect((await receive(owner, id, [[lines[0], "1"]])).status()).toBe(200);
});

test("repeated and simultaneous requests move stock once", async ({ newClient }) => {
  const stock = await createStock(newClient);
  const { owner, from, to, nail, pipe } = stock;
  const key = randomUUID();
  const line = [{ productId: nail.id, quantity: "10" }];
  const [first, again] = [await send(stock, owner, line, {}, key), await send(stock, owner, line, {}, key)];
  expect(await again.json()).toEqual(await first.json());
  expect(again.headers()["idempotency-replayed"]).toBe("true");
  expect(await stock.balance(nail.id, from.id)).toBe("90.0000");

  // Received twice, and received and cancelled, at the same time: only one wins.
  const { transfer } = await first.json();
  const results = await Promise.all([
    receive(owner, transfer.id, [[transfer.lines[0], "10"]]),
    receive(owner, transfer.id, [[transfer.lines[0], "10"]]),
    cancel(owner, transfer.id),
  ]);
  expect(results.map((response) => response.status()).sort()).toEqual([200, 409, 409]);
  expect(await stock.total(nail.id)).toBe("100.0000");

  // In both directions at once, with the lines in another order: nobody blocks anybody.
  const both = [
    { productId: nail.id, quantity: "1" },
    { productId: pipe.id, quantity: "1" },
  ];
  const back = { fromWarehouseId: to.id, toWarehouseId: from.id };
  const many = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      i % 2 ? send(stock, owner, both) : send(stock, owner, [...both].reverse(), back),
    ),
  );
  expect(many.map((response) => response.status())).toEqual(Array(10).fill(201));
  const numbers = await Promise.all(many.map(async (response) => (await response.json()).transfer.number));
  expect(numbers.sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  expect([await stock.total(nail.id), await stock.total(pipe.id)]).toEqual(["100.0000", "10.5000"]);
});

test.describe("with a despatch guide", () => {
  const carriage = (more: object = {}) => ({
    transportDate: toLimaDateString(new Date()),
    transport: { kind: "private_light" },
    grossWeight: { value: "20" },
    packages: 2,
    ...more,
  });
  const PLACES = [
    { address: "Av. Principal 100", ubigeo: "150101" },
    { address: "Jr. Norte 45", ubigeo: "150110" },
  ];
  /** Both branches with their address, and what sends 5 nails. */
  async function setUp(newClient: Parameters<typeof createStock>[0]) {
    const stock = await createStock(newClient);
    for (const [index, { id }] of [stock.main, stock.north].entries()) {
      expect((await stock.owner.patch(`/api/v1/branches/${id}`, { data: PLACES[index] })).status()).toBe(200);
    }
    const lines = [{ productId: stock.nail.id, quantity: "5" }];
    const issue = (client: APIRequestContext, id: string, more?: object) =>
      post(client, `stock-transfers/${id}/guide`, carriage(more));
    return { ...stock, stock, lines, issue };
  }

  test("sends and issues it at once, and the goods move only once", async ({ newClient, newBranchClient }) => {
    const { stock, tenantId, owner, main, north, nail, from, lines, issue } = await setUp(newClient);
    const sender = await newBranchClient(tenantId, [main.id], "warehouse");
    const response = await send(stock, sender, lines, { guide: carriage() });
    expect(response.status(), await response.text()).toBe(201);
    const { transfer } = await response.json();
    expect(transfer.guide).toEqual({ id: expect.any(String), series: "T001", number: 1, status: "pending" });
    expect(await stock.balance(nail.id, from.id)).toBe("95.0000");

    const { guide } = await (await sender.get(`/api/v1/despatch-guides/${transfer.guide.id}`)).json();
    expect(guide).toMatchObject({
      branchId: main.id,
      reason: { kind: "branch_transfer", description: null },
      recipient: { id: null, docType: "ruc", docNumber: guide.issuer.ruc, name: guide.issuer.name },
      transfer: { id: transfer.id, number: transfer.number },
      salesDocument: null,
      origin: PLACES[0],
      destination: { ...PLACES[1], establishmentCode: "0001" },
      movesStock: false,
      lines: [{ productId: nail.id, quantity: "5.0000" }],
    });
    const { total } = await (await owner.get(`/api/v1/despatch-guides?transferId=${transfer.id}`)).json();
    expect(total).toBe(1);
    expect(await errorOf(await issue(owner, transfer.id))).toEqual([409, "Este traslado ya tiene la guía T001-1."]);

    // Whoever receives sees which guide the goods come with.
    const receiver = await newBranchClient(tenantId, [north.id], "warehouse");
    const read = await (await receiver.get(`${PATH}/${transfer.id}`)).json();
    expect(read.transfer.guide).toMatchObject({ id: transfer.guide.id, series: "T001", number: 1 });
  });

  test("one that was sent without it gets it later, only once", async ({ newClient, newBranchClient }) => {
    const { stock, tenantId, owner, north, lines, issue } = await setUp(newClient);
    const transfer = await sent(stock, owner, lines);
    const receiver = await newBranchClient(tenantId, [north.id], "warehouse");
    expect((await issue(receiver, transfer.id)).status()).toBe(403);
    expect((await issue(await newClient(tenantId, "sales"), transfer.id)).status()).toBe(403);
    expect((await issue((await setUp(newClient)).owner, transfer.id)).status()).toBe(404);
    const both = await Promise.all([issue(owner, transfer.id), issue(owner, transfer.id)]);
    expect(both.map((response) => response.status()).sort()).toEqual([201, 409]);
    expect((await receive(receiver, transfer.id, [[transfer.lines[0], "5"]])).status()).toBe(200);
    expect((await issue(owner, transfer.id)).status()).toBe(409);
  });

  /** Once SUNAT, which here is the fake, answered. */
  const answered = async (client: APIRequestContext, id: string, status: string) => {
    const get = async () => (await (await client.get(`/api/v1/despatch-guides/${id}/sending`)).json()).sending;
    await expect.poll(async () => (await get()).attempts[0]?.outcome, { timeout: 20_000 }).toBeTruthy();
    await expect.poll(async () => (await get()).status, { timeout: 20_000 }).toBe(status);
  };

  test("a transfer whose guide SUNAT accepted is not cancelled", async ({ newClient }) => {
    const { stock, owner, nail, from, lines } = await setUp(newClient);
    const { transfer } = await (await send(stock, owner, lines, { guide: carriage() })).json();
    await answered(owner, transfer.guide.id, "accepted");
    expect(await errorOf(await cancel(owner, transfer.id))).toEqual([
      409,
      "SUNAT puede tener la guía T001-1 de este traslado. Anúlala primero.",
    ]);
    expect(await stock.balance(nail.id, from.id)).toBe("95.0000");

    // Once voided in SUNAT's portal. The goods are of the transfer, which gives them back when it is cancelled.
    const voided = { as: "voided", reason: "El camión no llegó a salir", checkedInSunat: true };
    const closed = await owner.post(`/api/v1/despatch-guides/${transfer.guide.id}/close`, { data: voided });
    expect(closed.status(), await closed.text()).toBe(200);
    expect(await stock.balance(nail.id, from.id)).toBe("95.0000");
    expect((await cancel(owner, transfer.id)).status()).toBe(200);
    expect(await stock.balance(nail.id, from.id)).toBe("100.0000");
  });

  test("cancelling the transfer cancels the guide that SUNAT does not have", async ({ newClient }) => {
    const { stock, owner, nail, from, lines } = await setUp(newClient);
    const guideThatFails = carriage({ note: "[sunat:unavailable]" });
    const { transfer } = await (await send(stock, owner, lines, { guide: guideThatFails })).json();
    await answered(owner, transfer.guide.id, "pending");
    expect((await cancel(owner, transfer.id)).status()).toBe(200);
    const { guide } = await (await owner.get(`/api/v1/despatch-guides/${transfer.guide.id}`)).json();
    expect(guide.status).toBe("cancelled");
    expect(await stock.balance(nail.id, from.id)).toBe("100.0000");
    const { entries } = await (await owner.get(`/api/v1/audit-log?entityId=${guide.id}`)).json();
    expect(entries.map(({ action }: { action: string }) => action)).toEqual([
      "despatch_guide.cancelled",
      "despatch_guide.created",
    ]);
  });

  test("nothing is sent when its guide cannot be issued", async ({ newClient }) => {
    const { stock, owner, main, north, nail, from, lines } = await setUp(newClient);
    const refused: [object, number, string][] = [
      [{ transportDate: "2026-01-01" }, 409, "La fecha del traslado no puede ser anterior a hoy."],
      [{ packages: 0 }, 400, 'Dato inválido en "guide.packages".'],
      [{ grossWeight: undefined }, 400, 'Dato inválido en "guide.grossWeight".'],
      [
        { transport: { kind: "public", carrier: { ruc: "20999999002", name: "Transportes" } } },
        409,
        "El RUC del transportista no existe. Revísalo.",
      ],
    ];
    for (const [more, status, error] of refused) {
      expect(await errorOf(await send(stock, owner, lines, { guide: carriage(more) }))).toEqual([status, error]);
    }
    const other = await owner.post("/api/v1/warehouses", { data: { branchId: main.id, name: "Patio" } });
    const { warehouse } = await other.json();
    const near = { ...stock, to: warehouse };
    expect(await errorOf(await send(near, owner, lines, { guide: carriage() }))).toEqual([
      409,
      "Entre almacenes de la misma sucursal no hace falta una guía.",
    ]);
    await owner.patch(`/api/v1/branches/${north.id}`, { data: { ubigeo: null } });
    expect(await errorOf(await send(stock, owner, lines, { guide: carriage() }))).toEqual([
      409,
      `Falta la dirección o el ubigeo de la sucursal "${north.name}". Complétalos primero.`,
    ]);
    expect(await (await owner.get(PATH)).json()).toMatchObject({ total: 0 });
    expect(await stock.balance(nail.id, from.id)).toBe("100.0000");
  });
});
