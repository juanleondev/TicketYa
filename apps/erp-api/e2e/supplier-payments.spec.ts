import { randomUUID } from "node:crypto";
import { type APIRequestContext, createTwoBranches, errorOf, expect, test } from "./helpers";
import * as setup from "./purchase-setup";
import { audited, type Data, daysAgo, UNKNOWN } from "./purchase-setup";

const PATH = "/api/v1/supplier-payments";
type NewClient = Parameters<typeof createTwoBranches>[0];
type Paying = [{ id: string }, string][];

const send = (client: APIRequestContext, data: Data, key: string = randomUUID()) =>
  client.post(PATH, { data, headers: { "Idempotency-Key": key } });

async function paid(client: APIRequestContext, data: Data) {
  const response = await send(client, data);
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).payment;
}

/** Purchases on credit, of 23.60 each with IGV. */
async function setUp(newClient: NewClient) {
  const tenant = await setup.setUp(newClient);
  const { owner, supplier } = tenant;
  const buy = (change: Data = {}, client?: APIRequestContext) => tenant.buy({ paymentTermDays: 30, ...change }, client);
  const pay = (purchases: Paying, change: Data = {}): Data => ({
    supplierId: supplier.id,
    method: "transfer",
    purchases: purchases.map(([{ id }, amount]) => ({ purchaseId: id, amount })),
    ...change,
  });
  const read = async ({ id }: { id: string }) =>
    (await (await owner.get(`/api/v1/purchases/${id}`)).json()).purchase as {
      payable: { balance: string };
      payments: Data[];
    };
  const owed = async (purchase: { id: string }) => (await read(purchase)).payable.balance;
  const cancel = (id: string, client = owner) =>
    client.post(`${PATH}/${id}/void`, { data: { reason: "Mal digitado" } });
  const list = async (query = "", client = owner) => (await client.get(`${PATH}${query}`)).json();
  return { ...tenant, buy, pay, read, owed, cancel, cancelPurchase: tenant.cancel, list };
}

test("a payment is spread over several purchases, in parts, until nothing is owed", async ({ newClient }) => {
  const { owner, main, supplier, buy, pay, read, owed, debts } = await setUp(newClient);
  const [first, second] = [await buy(), await buy({ documentType: "other", series: null })];
  const payment = await paid(
    owner,
    pay(
      [
        [first, "23.6"],
        [second, "5.25"],
      ],
      { reference: " BCP   00123 " },
    ),
  );
  const { id, number } = second;
  expect(payment).toEqual({
    id: expect.any(String),
    branchId: main.id,
    supplier: { id: supplier.id, name: "Importadora Prueba S.A.", docNumber: "20999999027" },
    currency: "PEN",
    method: "transfer",
    reference: "BCP 00123",
    paidDate: daysAgo(0),
    total: "28.85",
    createdAt: expect.any(String),
    voidedAt: null,
    voidReason: null,
    purchases: [
      {
        ...{ id: first.id, documentType: "factura", series: "F001", number: first.number },
        ...{ amount: "23.60", balance: "0.00" },
      },
      // Without IGV: a paper without tax value.
      { id, documentType: "other", series: null, number, amount: "5.25", balance: "14.75" },
    ],
  });
  expect(await read(first)).toMatchObject({
    payable: { amount: "23.60", balance: "0.00" },
    payments: [
      {
        ...{ id: payment.id, method: "transfer", reference: "BCP 00123", paidDate: daysAgo(0) },
        ...{ amount: "23.60", voidedAt: null, voidReason: null },
      },
    ],
  });
  await paid(owner, pay([[second, "14.75"]], { method: "cash", paidDate: daysAgo(3) }));
  expect(await owed(second)).toBe("0.00");
  // Today's balance, also in the old ones. By the day they were paid.
  const again = await (await owner.get(`${PATH}/${payment.id}`)).json();
  expect(again.payment.purchases[1]).toMatchObject({ amount: "5.25", balance: "0.00" });
  expect((await read(second)).payments).toMatchObject([{ amount: "14.75" }, { amount: "5.25" }]);
  // Each one, with what was owed after it.
  expect((await debts()).filter(({ reason }) => reason === "supplier_payment")).toMatchObject(
    [
      ["-23.60", "0.00"],
      ["-5.25", "14.75"],
      ["-14.75", "0.00"],
    ].map(([amount, balance]) => expect.objectContaining({ amount, balance, userId: "user-owner" })),
  );
  expect(await audited(owner, payment.id, "supplier_payment")).toEqual(["supplier_payment.registered"]);
  expect(await (await owner.get("/api/v1/payables")).json()).toMatchObject({ total: 0 });
  expect(await (await owner.get("/api/v1/payables?status=settled")).json()).toMatchObject({ total: 2 });
});

test("never more than what is owed", async ({ newClient }) => {
  const { owner, buy, pay, owed, list } = await setUp(newClient);
  const [first, second] = [await buy({ number: "1" }), await buy({ number: "2" })];
  await paid(owner, pay([[first, "20"]]));
  const both = pay([
    [second, "10"],
    [first, "3.61"],
  ]);
  expect(await errorOf(await send(owner, both))).toEqual([
    409,
    "De la compra F001-1 debes S/ 3.60: no puedes pagar S/ 3.61.",
  ]);
  // All of it or nothing.
  expect(await owed(second)).toBe("23.60");
  await paid(owner, pay([[first, "3.6"]]));
  expect(await errorOf(await send(owner, pay([[first, "0.01"]])))).toEqual([
    409,
    "La compra F001-1 ya no tiene deuda.",
  ]);
  expect((await list()).total).toBe(2);
});

test("a repeated request is saved once", async ({ newClient }) => {
  const { owner, buy, pay, owed, list } = await setUp(newClient);
  const purchase = await buy();
  const data = pay([[purchase, "10"]]);
  const key = randomUUID();
  const [one, two] = [await send(owner, data, key), await send(owner, data, key)];
  expect(await two.json()).toEqual(await one.json());
  expect((await list()).total).toBe(1);
  expect(await errorOf(await owner.post(PATH, { data }))).toEqual([
    400,
    "Falta la clave de operación (Idempotency-Key).",
  ]);
  // Another key is another payment, even with the same data.
  await paid(owner, data);
  expect(await owed(purchase)).toBe("3.60");
});

test("several payments at once never take more than what is owed", async ({ newClient }) => {
  const { owner, buy, pay, owed } = await setUp(newClient);
  const [first, second] = [await buy(), await buy()];
  const pairs: Paying = [
    [first, "10"],
    [second, "10"],
  ];
  const responses = await Promise.all(
    // In both orders, which must not block each other.
    Array.from({ length: 6 }, (_, n) => send(owner, pay(n % 2 ? pairs : [...pairs].reverse()))),
  );
  expect(responses.map((response) => response.status()).sort()).toEqual([201, 201, 409, 409, 409, 409]);
  expect([await owed(first), await owed(second)]).toEqual(["3.60", "3.60"]);
});

test("voiding makes the purchases owed again and keeps everything", async ({ newClient }) => {
  const { owner, supplier, buy, pay, read, owed, cancel, list, debts } = await setUp(newClient);
  const [first, second] = [await buy({ number: "1" }), await buy({ number: "2" })];
  await paid(owner, pay([[first, "5"]]));
  const wrong = await paid(
    owner,
    pay([
      [first, "18.6"],
      [second, "3"],
    ]),
  );
  const response = await cancel(wrong.id);
  expect(response.status(), await response.text()).toBe(200);
  expect((await response.json()).payment).toMatchObject({
    voidedAt: expect.any(String),
    voidReason: "Mal digitado",
    total: "21.60",
    purchases: [
      { amount: "18.60", balance: "18.60" },
      { amount: "3.00", balance: "23.60" },
    ],
  });
  expect([await owed(first), await owed(second)]).toEqual(["18.60", "23.60"]);
  expect((await read(second)).payments).toMatchObject([{ amount: "3.00", voidReason: "Mal digitado" }]);
  // Two purchases, three amounts paid and two undone.
  expect(await debts()).toHaveLength(7);
  expect(await errorOf(await cancel(wrong.id))).toEqual([409, "Este pago ya está anulado."]);
  const log = `/api/v1/audit-log?entity=supplier_payment&entityId=${wrong.id}`;
  const { entries, names } = await (await owner.get(log)).json();
  const after = expect.objectContaining({ supplierId: supplier.id, purchases: "F001-1: 18.60, F001-2: 3.00" });
  expect(entries).toMatchObject([
    { action: "supplier_payment.voided", after },
    { action: "supplier_payment.registered", after },
  ]);
  expect(names).toMatchObject({ [supplier.id]: "Importadora Prueba S.A." });

  // It can be typed again, and voided at once only one time.
  const right = await paid(owner, pay([[first, "18.6"]]));
  const twice = await Promise.all([cancel(right.id), cancel(right.id)]);
  expect(twice.map((one) => one.status()).sort()).toEqual([200, 409]);
  expect(await owed(first)).toBe("18.60");
  expect((await list("?status=voided")).total).toBe(2);
  expect((await list("?status=active")).total).toBe(1);
  expect((await list()).total).toBe(3);
});

test.describe("a cash purchase", () => {
  const payment = { method: "card", reference: "Visa 4321" };

  test("is born paid, on its date and with its method", async ({ newClient }) => {
    const { owner, buy, read, cancel, list } = await setUp(newClient);
    const issueDate = daysAgo(4);
    const purchase = await buy({ paymentTermDays: 0, issueDate, payment });
    expect(purchase).toMatchObject({
      payable: { amount: "23.60", balance: "0.00" },
      payments: [{ ...payment, paidDate: issueDate, amount: "23.60", voidedAt: null }],
    });
    expect(await list()).toMatchObject({ total: 1, payments: [{ ...payment, total: "23.60", paidDate: issueDate }] });
    const { id } = purchase.payments[0];
    expect(await audited(owner, id, "supplier_payment")).toEqual(["supplier_payment.registered"]);
    // It was not paid after all.
    expect((await cancel(id)).status()).toBe(200);
    expect(await read(purchase)).toMatchObject({ payable: { balance: "23.60" }, payments: [{ id }] });
  });

  test("without a method is owed until someone pays it", async ({ newClient }) => {
    const { owner, buy, pay, owed } = await setUp(newClient);
    const purchase = await buy({ paymentTermDays: 0 });
    expect(purchase).toMatchObject({ payable: { balance: "23.60" }, payments: [] });
    await paid(owner, pay([[purchase, "23.60"]]));
    expect(await owed(purchase)).toBe("0.00");
  });

  test("is paid when its draft is registered, and once if the request is repeated", async ({ newClient }) => {
    const { owner, purchase, list } = await setUp(newClient);
    const data = purchase({ payment });
    const draft = await (await setup.send(owner, { ...data, draft: true })).json();
    expect(draft.purchase).toMatchObject({ payable: null, payments: [] });
    expect((await list()).total).toBe(0);
    const { id, updatedAt } = draft.purchase;
    const register = () =>
      owner.put(`${setup.PATH}/${id}`, { data: { ...data, updatedAt }, headers: { "Idempotency-Key": id } });
    const [one, two] = [await register(), await register()];
    expect((await one.json()).purchase).toMatchObject({ payable: { balance: "0.00" }, payments: [payment] });
    expect(two.status()).toBe(200);
    expect((await list()).total).toBe(1);
  });

  test("for free has nothing to pay, and in dollars is paid in dollars", async ({ newClient }) => {
    const { nail, buy, list } = await setUp(newClient);
    const lines = [{ productId: nail.id, quantity: "1", unitCost: "0" }];
    expect(await buy({ paymentTermDays: 0, payment, lines })).toMatchObject({ total: "0.00", payments: [] });
    await buy({ paymentTermDays: 0, payment, currency: "USD", exchangeRate: "3.75" });
    expect(await list()).toMatchObject({ total: 1, payments: [{ currency: "USD", total: "23.60" }] });
  });

  test("wrong data", async ({ newClient }) => {
    const { owner, purchase, total } = await setUp(newClient);
    for (const change of [
      { payment, paymentTermDays: 30 },
      { payment: { method: "cheque" } },
      { payment: { method: "retention" } },
      { payment: {} },
      { payment: { ...payment, reference: " " } },
      { payment: { ...payment, amount: "1" } },
    ]) {
      const response = await setup.send(owner, purchase(change));
      expect(response.status(), JSON.stringify(change)).toBe(400);
    }
    expect(await total()).toBe(0);
  });
});

test("a purchase with payments is not voided until they are", async ({ newClient }) => {
  const { owner, buy, pay, cancel, cancelPurchase, debts } = await setUp(newClient);
  const purchase = await buy({ number: "1" });
  const { id } = await paid(owner, pay([[purchase, "1"]]));
  expect(await errorOf(await cancelPurchase(purchase.id))).toEqual([
    409,
    "Esta compra tiene pagos registrados. El dueño debe anularlos primero.",
  ]);
  expect((await cancel(id)).status()).toBe(200);
  expect((await cancelPurchase(purchase.id)).status()).toBe(200);
  expect((await debts()).at(-1)).toMatchObject({ reason: "purchase", amount: "-23.60", balance: "0.00" });
  expect(await errorOf(await send(owner, pay([[purchase, "1"]])))).toEqual([409, "La compra F001-1 está anulada."]);
});

test("a purchase is voided or paid, never both", async ({ newClient }) => {
  const { owner, buy, pay, owed, cancelPurchase } = await setUp(newClient);
  for (let round = 0; round < 4; round++) {
    const purchase = await buy();
    const [payment, voided] = await Promise.all([send(owner, pay([[purchase, "20"]])), cancelPurchase(purchase.id)]);
    expect([payment.status(), voided.status()].sort()).not.toEqual([200, 201]);
    expect([payment.status(), voided.status()]).toContain(409);
    expect(await owed(purchase)).toBe(voided.status() === 200 ? "0.00" : "3.60");
  }
});

test("goods given back after paying leave the supplier owing", async ({ newClient }) => {
  const { owner, buy, pay, owed, cancel } = await setUp(newClient);
  const purchase = await buy({ number: "1" });
  const { id } = await paid(owner, pay([[purchase, "23.6"]]));
  const note = await owner.post(`${setup.PATH}/${purchase.id}/credit-notes`, {
    data: {
      ...{ series: "FC01", number: "1", issueDate: daysAgo(0) },
      lines: [{ purchaseLineId: purchase.lines[0].id, quantity: "5" }],
    },
    headers: { "Idempotency-Key": randomUUID() },
  });
  expect(note.status(), await note.text()).toBe(201);
  expect(await owed(purchase)).toBe("-11.80");
  expect(await errorOf(await send(owner, pay([[purchase, "1"]])))).toEqual([
    409,
    "La compra F001-1 ya no tiene deuda.",
  ]);
  // The payment can still be corrected: what was not given back is owed.
  expect((await cancel(id)).status()).toBe(200);
  expect(await owed(purchase)).toBe("11.80");
});

test("in dollars, apart from the soles", async ({ newClient }) => {
  const { owner, buy, pay, owed } = await setUp(newClient);
  const soles = await buy({ number: "1" });
  const dollars = await buy({ number: "2", currency: "USD", exchangeRate: "3.75" });
  expect(await paid(owner, pay([[dollars, "23.59"]]))).toMatchObject({ currency: "USD", total: "23.59" });
  expect(await owed(dollars)).toBe("0.01");
  expect(await errorOf(await send(owner, pay([[dollars, "1"]])))).toEqual([
    409,
    "De la compra F001-2 debes US$ 0.01: no puedes pagar US$ 1.00.",
  ]);
  const mixed = pay([
    [soles, "1"],
    [dollars, "0.01"],
  ]);
  expect(await errorOf(await send(owner, mixed))).toEqual([
    409,
    "Hay compras en soles y en dólares: registra un pago por cada moneda.",
  ]);
});

test("purchases of another supplier, of another branch, drafts, or that do not exist", async ({ newClient }) => {
  const { owner, there, addSupplier, buy, pay, purchase, list } = await setUp(newClient);
  const other = await addSupplier("20999999108", "Otra Prueba S.A.");
  const mine = await buy({ number: "1" });
  const theirs = await buy({ number: "2", supplierId: other.id });
  const north = await buy({ number: "3", warehouseId: there });
  const draft = (await (await setup.send(owner, purchase({ draft: true }))).json()).purchase;
  const refused = async (data: Data) => errorOf(await send(owner, data));
  expect(await refused(pay([[theirs, "1"]]))).toEqual([409, "La compra F001-2 es de otro proveedor."]);
  expect(
    await refused(
      pay([
        [mine, "1"],
        [north, "1"],
      ]),
    ),
  ).toEqual([409, "Las compras son de sucursales distintas: registra un pago por cada una."]);
  for (const missing of [{ id: UNKNOWN }, draft]) {
    expect(await refused(pay([[missing, "1"]]))).toEqual([404, "Compra no encontrada."]);
  }
  expect(await refused(pay([[mine, "1"]], { paidDate: daysAgo(-1) }))).toEqual([
    400,
    "La fecha del pago no puede ser futura.",
  ]);
  expect((await list()).total).toBe(0);
  // Paid in advance: the supplier sent the document later.
  expect(await paid(owner, pay([[mine, "1"]], { paidDate: daysAgo(9) }))).toMatchObject({ paidDate: daysAgo(9) });
});

test("wrong data", async ({ newClient }) => {
  const { owner, buy, pay, cancel } = await setUp(newClient);
  const purchase = await buy();
  const line = { purchaseId: purchase.id, amount: "1" };
  const bad: Data[] = [
    { supplierId: undefined },
    { supplierId: "x" },
    { method: "retention" },
    { method: undefined },
    { reference: " " },
    { reference: "x".repeat(101) },
    { paidDate: "2026-02-30" },
    { paidDate: "1926-12-30" },
    { purchases: [] },
    { purchases: undefined },
    { purchases: [line, line] },
    { purchases: [{ ...line, purchaseId: "x" }] },
    ...["0", "0.00", "-1", "1.001", "1,5", "1e2", "", 1].map((amount) => ({ purchases: [{ ...line, amount }] })),
    { total: "1" },
  ];
  for (const change of bad) {
    const response = await send(owner, pay([[purchase, "1"]], change));
    expect(response.status(), JSON.stringify(change)).toBe(400);
  }
  for (const query of ["?status=x", "?method=x", "?supplierId=x", "?from=2026-02-02&to=2026-02-01"]) {
    expect((await owner.get(PATH + query)).status(), query).toBe(400);
  }
  expect((await cancel("x")).status()).toBe(400);
  expect(await errorOf(await cancel(UNKNOWN))).toEqual([404, "No encontramos este pago."]);
  expect(await errorOf(await owner.get(`${PATH}/${UNKNOWN}`))).toEqual([404, "No encontramos este pago."]);
  const { id } = await paid(owner, pay([[purchase, "1"]]));
  for (const data of [{}, { reason: "  a " }, { reason: "x".repeat(301) }]) {
    expect((await owner.post(`${PATH}/${id}/void`, { data })).status()).toBe(400);
  }
});

test("the list filters by supplier, method, day and branch, by pages", async ({ newClient }) => {
  const { owner, main, there, supplier, addSupplier, buy, pay, list } = await setUp(newClient);
  const other = await addSupplier("20999999108", "Otra Prueba S.A.");
  const one = await paid(owner, pay([[await buy(), "1"]], { paidDate: daysAgo(2) }));
  const two = await paid(owner, pay([[await buy({ warehouseId: there }), "2"]], { method: "cash" }));
  const theirs = await buy({ supplierId: other.id });
  const three = await paid(owner, pay([[theirs, "3"]], { supplierId: other.id }));
  const ids = async (query: string) => (await list(query)).payments.map(({ id }: { id: string }) => id);
  expect(await ids("")).toEqual([three.id, two.id, one.id]);
  expect(await ids(`?supplierId=${supplier.id}`)).toEqual([two.id, one.id]);
  expect(await ids("?method=cash")).toEqual([two.id]);
  expect(await ids(`?branchId=${main.id}`)).toEqual([three.id, one.id]);
  expect(await ids(`?from=${daysAgo(0)}&to=${daysAgo(0)}`)).toEqual([three.id, two.id]);
  expect(await ids(`?to=${daysAgo(1)}`)).toEqual([one.id]);
  expect(await list("?pageSize=1&page=2")).toMatchObject({ page: 2, total: 3, payments: [{ id: two.id }] });
  // The list has no purchases, only the payment does.
  expect((await list()).payments[0]).not.toHaveProperty("purchases");
});

test("who may see, pay and void, and in which branch", async ({ newClient, newBranchClient }) => {
  const { owner, tenantId, main, north, there, buy, pay, cancel, list } = await setUp(newClient);
  const [here, hiddenPurchase] = [await buy(), await buy({ warehouseId: there })];
  const warehouse = await newBranchClient(tenantId, [main.id], "warehouse");
  const payment = await paid(warehouse, pay([[here, "10"]]));
  const hidden = await paid(owner, pay([[hiddenPurchase, "10"]]));

  // Another branch looks as if it did not exist.
  expect(await errorOf(await send(warehouse, pay([[hiddenPurchase, "1"]])))).toEqual([404, "Compra no encontrada."]);
  expect((await warehouse.get(`${PATH}/${hidden.id}`)).status()).toBe(404);
  expect((await list("", warehouse)).payments).toHaveLength(1);
  expect((await warehouse.get(`${PATH}?branchId=${north.id}`)).status()).toBe(403);
  const forbidden = [403, "No tienes permiso para hacer esto."];
  expect(await errorOf(await cancel(payment.id, warehouse))).toEqual(forbidden);

  const accountant = await newClient(tenantId, "accountant");
  expect((await list("", accountant)).total).toBe(2);
  expect((await accountant.get(`${PATH}/${hidden.id}`)).status()).toBe(200);
  expect(await errorOf(await send(accountant, pay([[here, "1"]])))).toEqual(forbidden);
  expect(await errorOf(await cancel(payment.id, accountant))).toEqual(forbidden);

  const sales = await newClient(tenantId, "sales");
  for (const response of [
    await sales.get(PATH),
    await sales.get(`${PATH}/${payment.id}`),
    await send(sales, pay([[here, "1"]])),
    await cancel(payment.id, sales),
  ]) {
    expect(await errorOf(response)).toEqual(forbidden);
  }

  // Another business.
  const stranger = await createTwoBranches(newClient);
  expect((await stranger.owner.get(`${PATH}/${payment.id}`)).status()).toBe(404);
  expect((await cancel(payment.id, stranger.owner)).status()).toBe(404);
  expect((await send(stranger.owner, pay([[here, "1"]]))).status()).toBe(404);
  expect((await list("", stranger.owner)).total).toBe(0);
});
