import { randomUUID } from "node:crypto";
import { type APIRequestContext, createTwoBranches, errorOf, expect, test } from "./helpers";
import { audited, type Data, daysAgo, post, UNKNOWN } from "./purchase-setup";

const PATH = "/api/v1/collections";
type NewClient = Parameters<typeof createTwoBranches>[0];

const send = (client: APIRequestContext, data: Data, key: string = randomUUID()) =>
  client.post(PATH, { data, headers: { "Idempotency-Key": key } });

async function received(client: APIRequestContext, data: Data) {
  const response = await send(client, data);
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).collection;
}

/** Two branches and two customers with credit, each document with one line of text. */
async function setUp(newClient: NewClient) {
  const tenant = await createTwoBranches(newClient);
  const { owner, main } = tenant;
  const addCustomer = (docNumber: string, name: string) =>
    post(owner, "parties", {
      ...{ docType: "ruc", docNumber, name, isCustomer: true },
      ...{ paymentTermDays: 30, creditLimit: "100000" },
    });
  const customer = await addCustomer("20999999027", "Constructora Prueba S.A.");
  const other = await addCustomer("20999999108", "Otra Prueba S.A.");
  /** On credit, 100.00 for the first customer in the main branch. */
  const sell = (change: Data = {}, total = "100") =>
    post(owner, "sales-documents", {
      ...{ branchId: main.id, type: "factura", customerId: customer.id },
      lines: [{ description: "Servicio", quantity: "1", unitPrice: total }],
      payment: { condition: "credit" },
      ...change,
    });
  const pay = (documents: [{ id: string }, string][], change: Data = {}): Data => ({
    customerId: customer.id,
    method: "transfer",
    documents: documents.map(([{ id }, amount]) => ({ documentId: id, amount })),
    ...change,
  });
  const paymentOf = async ({ id }: { id: string }) =>
    (await (await owner.get(`/api/v1/sales-documents/${id}`)).json()).document.payment;
  const cancel = (id: string, client = owner) =>
    client.post(`${PATH}/${id}/void`, { data: { reason: "Mal digitado" } });
  const list = async (query = "", client = owner) => (await client.get(`${PATH}${query}`)).json();
  return { ...tenant, customer, other, sell, pay, paymentOf, cancel, list };
}

test("a payment is spread over several documents, in parts, until nothing is owed", async ({ newClient }) => {
  const { owner, main, customer, sell, pay, paymentOf } = await setUp(newClient);
  const [first, second] = [await sell(), await sell({}, "50.50")];
  const collection = await received(
    owner,
    pay(
      [
        [first, "100"],
        [second, "20.25"],
      ],
      { reference: " BCP   00123 " },
    ),
  );
  expect(collection).toEqual({
    id: expect.any(String),
    branchId: main.id,
    branchName: main.name,
    customer: { id: customer.id, name: "Constructora Prueba S.A.", docNumber: "20999999027" },
    currency: "PEN",
    method: "transfer",
    reference: "BCP 00123",
    receivedDate: daysAgo(0),
    total: "120.25",
    createdAt: expect.any(String),
    voidedAt: null,
    voidReason: null,
    documents: [
      { id: first.id, type: "factura", series: "F001", number: 1, amount: "100.00", balance: "0.00" },
      { id: second.id, type: "factura", series: "F001", number: 2, amount: "20.25", balance: "30.25" },
    ],
  });
  expect(await paymentOf(first)).toMatchObject({ paid: "100.00", balance: "0.00" });
  expect(await paymentOf(second)).toMatchObject({
    paid: "20.25",
    balance: "30.25",
    payments: [{ method: "transfer", amount: "20.25", reference: "BCP 00123", collectionId: collection.id }],
  });

  const retention = await received(owner, pay([[second, "1.52"]], { method: "retention", reference: "R001-9" }));
  expect(retention).toMatchObject({ method: "retention", total: "1.52", documents: [{ balance: "28.73" }] });
  await received(owner, pay([[second, "28.73"]], { method: "cash" }));
  expect(await paymentOf(second)).toMatchObject({ paid: "50.50", balance: "0.00" });
  // Today's balance, also in the old ones.
  const again = await (await owner.get(`${PATH}/${collection.id}`)).json();
  expect(again.collection.documents[1]).toMatchObject({ amount: "20.25", balance: "0.00" });
  expect(await audited(owner, collection.id, "collection")).toEqual(["collection.registered"]);
});

test("never more than what is owed", async ({ newClient }) => {
  const { owner, sell, pay, paymentOf, list } = await setUp(newClient);
  const [first, second] = [await sell(), await sell()];
  await received(owner, pay([[first, "60"]]));
  const both = pay([
    [second, "10"],
    [first, "40.01"],
  ]);
  expect(await errorOf(await send(owner, both))).toEqual([409, "F001-1 debe S/ 40.00: no puedes cobrar S/ 40.01."]);
  // All of it or nothing.
  expect((await paymentOf(second)).paid).toBe("0.00");
  await received(owner, pay([[first, "40"]]));
  expect(await errorOf(await send(owner, pay([[first, "0.01"]])))).toEqual([409, "F001-1 ya no debe nada."]);
  const cash = await sell({ payment: { condition: "cash", payments: [{ method: "cash" }] } });
  expect(await errorOf(await send(owner, pay([[cash, "1"]])))).toEqual([409, "F001-3 ya no debe nada."]);
  expect((await list()).total).toBe(2);
});

test("a repeated request is saved once", async ({ newClient }) => {
  const { owner, sell, pay, paymentOf, list } = await setUp(newClient);
  const data = pay([[await sell(), "10"]]);
  const key = randomUUID();
  const [one, two] = [await send(owner, data, key), await send(owner, data, key)];
  expect(await two.json()).toEqual(await one.json());
  expect((await list()).total).toBe(1);
  expect(await errorOf(await owner.post(PATH, { data }))).toEqual([
    400,
    "Falta la clave de operación (Idempotency-Key).",
  ]);
  // Another key is another payment, even with the same data.
  await received(owner, data);
  const id = (data.documents as { documentId: string }[])[0]?.documentId as string;
  expect((await paymentOf({ id })).paid).toBe("20.00");
});

test("two payments at once never take more than what is owed", async ({ newClient }) => {
  const { owner, sell, pay, paymentOf } = await setUp(newClient);
  const [first, second] = [await sell(), await sell()];
  const pairs: [{ id: string }, string][] = [
    [first, "40"],
    [second, "40"],
  ];
  const responses = await Promise.all(
    // In both orders, which must not block each other.
    Array.from({ length: 6 }, (_, n) => send(owner, pay(n % 2 ? pairs : [...pairs].reverse()))),
  );
  expect(responses.map((response) => response.status()).sort()).toEqual([201, 201, 409, 409, 409, 409]);
  expect([(await paymentOf(first)).paid, (await paymentOf(second)).paid]).toEqual(["80.00", "80.00"]);
});

test("voiding makes the documents owe again and keeps everything", async ({ newClient }) => {
  const { owner, sell, pay, paymentOf, cancel, list } = await setUp(newClient);
  const [first, second] = [await sell(), await sell()];
  await received(owner, pay([[first, "5"]]));
  const wrong = await received(
    owner,
    pay([
      [first, "95"],
      [second, "30"],
    ]),
  );
  const response = await cancel(wrong.id);
  expect(response.status()).toBe(200);
  expect((await response.json()).collection).toMatchObject({
    voidedAt: expect.any(String),
    voidReason: "Mal digitado",
    total: "125.00",
    documents: [
      { amount: "95.00", balance: "95.00" },
      { amount: "30.00", balance: "100.00" },
    ],
  });
  expect(await paymentOf(first)).toMatchObject({ paid: "5.00", balance: "95.00", payments: [{ amount: "5.00" }] });
  expect(await paymentOf(second)).toMatchObject({ paid: "0.00", balance: "100.00", payments: [] });
  expect(await errorOf(await cancel(wrong.id))).toEqual([409, "Este cobro ya está anulado."]);
  expect(await audited(owner, wrong.id, "collection")).toEqual(["collection.voided", "collection.registered"]);
  // Which one it was, by the customer and its documents.
  const { entries } = await (await owner.get(`/api/v1/audit-log?entity=collection&entityId=${wrong.id}`)).json();
  const names = { customer: "Constructora Prueba S.A.", documents: "F001-1: 95.00, F001-2: 30.00" };
  expect(entries.map((entry: { after: object }) => entry.after)).toEqual([
    expect.objectContaining(names),
    expect.objectContaining(names),
  ]);

  // It can be typed again, and voided at once only one time.
  const right = await received(owner, pay([[first, "95"]]));
  const twice = await Promise.all([cancel(right.id), cancel(right.id)]);
  expect(twice.map((one) => one.status()).sort()).toEqual([200, 409]);
  expect((await paymentOf(first)).paid).toBe("5.00");
  expect((await list("?status=voided")).total).toBe(2);
  expect((await list("?status=active")).total).toBe(1);
  expect((await list()).total).toBe(3);
});

test("in dollars, apart from the soles", async ({ newClient }) => {
  const { owner, sell, pay, paymentOf } = await setUp(newClient);
  await owner.put(`/api/v1/exchange-rates/${daysAgo(0)}`, { data: { buy: "3.7", sell: "3.75" } });
  const [soles, dollars] = [await sell(), await sell({ currency: "USD" })];
  expect(await received(owner, pay([[dollars, "99.99"]]))).toMatchObject({ currency: "USD", total: "99.99" });
  expect((await paymentOf(dollars)).balance).toBe("0.01");
  expect(await errorOf(await send(owner, pay([[dollars, "1"]])))).toEqual([
    409,
    "F001-2 debe US$ 0.01: no puedes cobrar US$ 1.00.",
  ]);
  const mixed = pay([
    [soles, "1"],
    [dollars, "0.01"],
  ]);
  expect(await errorOf(await send(owner, mixed))).toEqual([
    409,
    "Hay comprobantes en soles y en dólares: registra un cobro por cada moneda.",
  ]);
});

test("documents of someone else, of another branch, or that do not exist", async ({ newClient }) => {
  const { owner, north, other, sell, pay, list } = await setUp(newClient);
  const [mine, theirs, there] = [
    await sell(),
    await sell({ customerId: other.id }),
    await sell({ branchId: north.id }),
  ];
  const refused = async (data: Data) => errorOf(await send(owner, data));
  expect(await refused(pay([[theirs, "1"]]))).toEqual([409, 'F001-2 no es de "Constructora Prueba S.A.".']);
  expect(
    await refused(
      pay([
        [mine, "1"],
        [there, "1"],
      ]),
    ),
  ).toEqual([409, "Los comprobantes son de sucursales distintas: registra un cobro por cada una."]);
  expect(await refused(pay([[{ id: UNKNOWN }, "1"]]))).toEqual([404, "Comprobante no encontrado."]);
  expect(await refused(pay([[mine, "1"]], { customerId: UNKNOWN }))).toEqual([404, "Cliente no encontrado."]);
  expect(await refused(pay([[mine, "1"]], { receivedDate: daysAgo(-1) }))).toEqual([
    400,
    "La fecha del cobro no puede ser futura.",
  ]);
  expect(await refused(pay([[mine, "1"]], { receivedDate: daysAgo(1) }))).toEqual([
    409,
    "La venta de F001-1 es posterior a la fecha del cobro.",
  ]);
  expect((await list()).total).toBe(0);
});

test("wrong data", async ({ newClient }) => {
  const { owner, sell, pay, cancel } = await setUp(newClient);
  const document = await sell();
  const line = { documentId: document.id, amount: "1" };
  const bad: Data[] = [
    { customerId: undefined },
    { customerId: "x" },
    { method: "cheque" },
    { method: undefined },
    { reference: " " },
    { reference: "x".repeat(101) },
    { receivedDate: "2026-02-30" },
    { receivedDate: "hoy" },
    { documents: [] },
    { documents: undefined },
    { documents: [line, line] },
    { documents: [{ ...line, documentId: "x" }] },
    ...["0", "0.00", "-1", "1.001", "1,5", "1e2", "", 1].map((amount) => ({ documents: [{ ...line, amount }] })),
    { total: "1" },
  ];
  for (const change of bad) {
    const response = await send(owner, pay([[document, "1"]], change));
    expect(response.status(), JSON.stringify(change)).toBe(400);
  }
  for (const query of ["?status=x", "?method=x", "?customerId=x", "?from=2026-02-02&to=2026-02-01"]) {
    expect((await owner.get(PATH + query)).status(), query).toBe(400);
  }
  expect((await cancel("x")).status()).toBe(400);
  expect(await errorOf(await cancel(UNKNOWN))).toEqual([404, "No encontramos este cobro."]);
  expect(await errorOf(await owner.get(`${PATH}/${UNKNOWN}`))).toEqual([404, "No encontramos este cobro."]);
  const { id } = await received(owner, pay([[document, "1"]]));
  for (const data of [{}, { reason: "  a " }, { reason: "x".repeat(301) }]) {
    expect((await owner.post(`${PATH}/${id}/void`, { data })).status()).toBe(400);
  }
});

test("the list filters by customer, method, day and branch, by pages", async ({ newClient }) => {
  const { owner, main, north, customer, other, sell, pay, list } = await setUp(newClient);
  const one = await received(owner, pay([[await sell(), "1"]]));
  const two = await received(owner, pay([[await sell({ branchId: north.id }), "2"]], { method: "cash" }));
  const theirs = await sell({ customerId: other.id });
  const three = await received(owner, pay([[theirs, "3"]], { customerId: other.id }));
  const ids = async (query: string) => (await list(query)).collections.map(({ id }: { id: string }) => id);
  expect(await ids("")).toEqual([three.id, two.id, one.id]);
  expect(await ids(`?customerId=${customer.id}`)).toEqual([two.id, one.id]);
  expect(await ids("?method=cash")).toEqual([two.id]);
  expect(await ids(`?branchId=${main.id}`)).toEqual([three.id, one.id]);
  expect(await ids(`?from=${daysAgo(0)}&to=${daysAgo(0)}`)).toHaveLength(3);
  expect(await ids(`?to=${daysAgo(1)}`)).toEqual([]);
  expect(await list("?pageSize=1&page=2")).toMatchObject({ page: 2, total: 3, collections: [{ id: two.id }] });
  // The list has no documents, only the collection does.
  expect((await list()).collections[0]).not.toHaveProperty("documents");
});

test("who may see, receive and void, and in which branch", async ({ newClient, newBranchClient }) => {
  const { owner, tenantId, main, north, sell, pay, cancel, list } = await setUp(newClient);
  const [here, there] = [await sell(), await sell({ branchId: north.id })];
  const seller = await newBranchClient(tenantId, [main.id], "sales");
  const collection = await received(seller, pay([[here, "10"]]));
  const hidden = await received(owner, pay([[there, "10"]]));

  // Another branch looks as if it did not exist.
  expect(await errorOf(await send(seller, pay([[there, "1"]])))).toEqual([404, "Comprobante no encontrado."]);
  expect((await seller.get(`${PATH}/${hidden.id}`)).status()).toBe(404);
  expect((await list("", seller)).collections).toHaveLength(1);
  expect((await seller.get(`${PATH}?branchId=${north.id}`)).status()).toBe(403);
  const forbidden = [403, "No tienes permiso para hacer esto."];
  expect(await errorOf(await cancel(collection.id, seller))).toEqual(forbidden);

  const accountant = await newClient(tenantId, "accountant");
  expect((await list("", accountant)).total).toBe(2);
  expect((await accountant.get(`${PATH}/${hidden.id}`)).status()).toBe(200);
  expect(await errorOf(await send(accountant, pay([[here, "1"]])))).toEqual(forbidden);
  expect(await errorOf(await cancel(collection.id, accountant))).toEqual(forbidden);

  const warehouse = await newClient(tenantId, "warehouse");
  for (const response of [
    await warehouse.get(PATH),
    await warehouse.get(`${PATH}/${collection.id}`),
    await send(warehouse, pay([[here, "1"]])),
  ]) {
    expect(await errorOf(response)).toEqual(forbidden);
  }

  // Another business.
  const stranger = await createTwoBranches(newClient);
  expect((await stranger.owner.get(`${PATH}/${collection.id}`)).status()).toBe(404);
  expect((await cancel(collection.id, stranger.owner)).status()).toBe(404);
  expect((await list("", stranger.owner)).total).toBe(0);
});

test("a payment gives the customer its credit back, and voiding it takes it again", async ({ newClient }) => {
  const { owner, main, sell, pay, cancel } = await setUp(newClient);
  const small = await post(owner, "parties", {
    ...{ docType: "ruc", docNumber: "20999999353", name: "Límite Corto S.A.", isCustomer: true },
    ...{ paymentTermDays: 30, creditLimit: "100" },
  });
  const change = { customerId: small.id };
  const document = await sell(change);
  const more = {
    ...{ branchId: main.id, type: "factura", customerId: small.id, payment: { condition: "credit" } },
    lines: [{ description: "Servicio", quantity: "1", unitPrice: "40" }],
  };
  const sellMore = () =>
    owner.post("/api/v1/sales-documents", { data: more, headers: { "Idempotency-Key": randomUUID() } });
  expect((await sellMore()).status()).toBe(409);
  const { id } = await received(owner, pay([[document, "40"]], change));
  expect((await sellMore()).status()).toBe(201);
  // The customer goes above the limit, but the mistake can always be undone.
  expect((await cancel(id)).status()).toBe(200);
  expect((await sellMore()).status()).toBe(409);
});

test("the next date to pay moves on as the instalments are paid, in the list and in the document", async ({
  newClient,
}) => {
  const { owner, sell, pay, paymentOf, cancel } = await setUp(newClient);
  const [soon, later] = [daysAgo(-10), daysAgo(-20)];
  const instalments = [
    { amount: "40", dueDate: soon },
    { amount: "60", dueDate: later },
  ];
  const sale = await sell({ payment: { condition: "credit", instalments } });
  const expectNext = async (nextDueDate: string | null, balance: string) => {
    const { documents, totals } = await (await owner.get("/api/v1/sales-documents")).json();
    expect(documents[0].payment).toMatchObject({ nextDueDate, balance });
    expect(await paymentOf(sale)).toMatchObject({ nextDueDate, balance });
    expect(totals).toEqual([{ currency: "PEN", documents: 1, total: "100.00", balance }]);
  };
  await expectNext(soon, "100.00");
  await received(owner, pay([[sale, "39.99"]]));
  await expectNext(soon, "60.01");
  const cent = await received(owner, pay([[sale, "0.01"]]));
  await expectNext(later, "60.00");
  expect((await cancel(cent.id)).status()).toBe(200);
  await expectNext(soon, "60.01");
  await received(owner, pay([[sale, "60.01"]]));
  await expectNext(null, "0.00");
});
