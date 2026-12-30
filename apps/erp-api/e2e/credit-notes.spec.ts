import { randomUUID } from "node:crypto";
import { toLimaDateString } from "@ticketya/shared";
import { Client } from "pg";
import { type APIRequestContext, createTwoBranches, errorOf, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/sales-documents";
const UNKNOWN = "01900000-0000-7000-8000-00000000ffff";
const ALL = { reasonCode: "06", reason: "Devolvió todo", returnsGoods: true };
const SOME = { reasonCode: "07", reason: "Devolvió una parte", returnsGoods: true };
const LESS = { reasonCode: "09", reason: "Precio mal puesto", returnsGoods: false };

const send = (client: APIRequestContext, path: string, data: object, key: string = randomUUID()) =>
  client.post(`/api/v1/${path}`, { data, headers: { "Idempotency-Key": key } });
const credit = (client: APIRequestContext, id: string, data: object, key?: string) =>
  send(client, `sales-documents/${id}/credit-notes`, data, key);

async function created(request: ReturnType<typeof send>) {
  const response = await request;
  expect(response.status(), await response.text()).toBe(201);
  return Object.values(await response.json())[0] as { id: string } & Record<string, unknown>;
}

/** What SUNAT answered, without waiting for the queue, which leaves the document alone from here on. */
async function answer(id: string, status: string) {
  const client = new Client({ connectionString: process.env.ERP_E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query("update sales_document set status = $1, send_next_at = null where id = $2", [status, id]);
  } finally {
    await client.end();
  }
}

/** A factura of 3 nails at S/ 10 and a service of S/ 50, already accepted, in the main branch. */
async function setUp(newClient: Parameters<typeof createTwoBranches>[0], terms: object = {}) {
  const tenant = await createTwoBranches(newClient);
  const { owner, main } = tenant;
  const { units } = await (await owner.get("/api/v1/units")).json();
  const unitId = units.find((row: { sunatCode: string }) => row.sunatCode === "NIU").id;
  const nail = await created(send(owner, "products", { name: "Clavo", sku: "CLA", unitId }));
  const customer = await created(
    send(owner, "parties", {
      docType: "ruc",
      docNumber: "20999999027",
      name: "Cliente S.A.",
      isCustomer: true,
      ...terms,
    }),
  );
  const issue = async (more: object = {}) => {
    const lines = [
      { productId: nail.id, quantity: "3", unitPrice: "10" },
      { description: "Corte", unit: "ZZ", quantity: "1", unitPrice: "50" },
    ];
    const payment = { condition: "cash", payments: [{ method: "cash" }] };
    const sale = { branchId: main.id, type: "factura", customerId: customer.id, lines, payment, ...more };
    return created(send(owner, "sales-documents", sale));
  };
  const accepted = async (more: object = {}) => {
    const document = await issue(more);
    await answer(document.id, "accepted");
    return document;
  };
  const notesOf = async (id: string) => (await (await owner.get(`${PATH}?affectedId=${id}`)).json()).documents;
  return { ...tenant, nail, customer, issue, accepted, notesOf };
}

test("credits a whole factura, and says what it credits", async ({ newClient }) => {
  const { owner, main, nail, accepted, notesOf } = await setUp(newClient);
  const sale = await accepted();
  const note = await created(credit(owner, sale.id, { ...ALL, reason: " Devolvió  todo " }));
  const { customer, taxed, igv, total, lines, currency, igvPercentage } = sale;
  expect(note).toMatchObject({
    ...{ customer, taxed, igv, total, lines, currency, igvPercentage },
    branchId: main.id,
    type: "factura_credit_note",
    series: "FC01",
    number: 1,
    status: "pending",
    issueDate: toLimaDateString(new Date()),
    needsReview: false,
    credits: {
      id: sale.id,
      series: "F001",
      number: 1,
      reasonCode: "06",
      reason: "Devolvió todo",
      returnsGoods: true,
    },
    payment: null,
  });
  // Sent by itself, like a sale.
  const read = async () => (await (await owner.get(`${PATH}/${note.id}`)).json()).document;
  await expect.poll(async () => (await read()).status, { timeout: 20_000 }).toBe("accepted");
  expect(await read()).toEqual({ ...note, status: "accepted" });
  expect((await (await owner.get(`${PATH}/${sale.id}`)).json()).document).toEqual({
    ...sale,
    status: "accepted",
    payment: { ...(sale.payment as object), toReturn: "80.00" },
  });

  // It is in the list, but it neither owes anything nor is something paid.
  const ids = async (query: string) =>
    (await (await owner.get(`${PATH}?${query}`)).json()).documents.map((row: { id: string }) => row.id);
  expect(await notesOf(sale.id)).toMatchObject([{ id: note.id, credits: note.credits, payment: null }]);
  expect(await ids("")).toEqual([note.id, sale.id]);
  expect(await ids("type=factura_credit_note")).toEqual([note.id]);
  expect(await ids("number=FC01-1")).toEqual([note.id]);
  expect(await ids("unpaid=true")).toEqual([]);
  expect(await ids("unpaid=false")).toEqual([sale.id]);
  expect(await ids("needsReview=true")).toEqual([sale.id]);
  expect(await ids("needsReview=false")).toEqual([note.id]);

  const { entries } = await (await owner.get(`/api/v1/audit-log?entityId=${note.id}`)).json();
  expect(entries.at(-1)).toMatchObject({ action: "sales_document.created", entity: "sales_document" });
  expect(entries.at(-1).after).toMatchObject({ affected: "F001-1", reasonCode: "06" });
  expect(nail.id).toBe((note.lines as { productId: string }[])[0]?.productId);
});

test("the goods come back and the debt goes down when SUNAT accepts, not before", async ({ newClient }) => {
  const { owner, nail, customer, accepted } = await setUp(newClient, { creditLimit: "1000", paymentTermDays: 30 });
  const lines = [
    { productId: nail.id, quantity: "3", unitPrice: "10" },
    // The fake SUNAT does what the text asks for.
    { description: "Corte [sunat:rejected]", unit: "ZZ", quantity: "1", unitPrice: "50" },
  ];
  const { id } = await accepted({ lines, payment: { condition: "credit" } });
  const settled = async (note: { id: string }, status: string) => {
    const read = async () => (await (await owner.get(`${PATH}/${note.id}`)).json()).document.status;
    await expect.poll(read, { timeout: 20_000 }).toBe(status);
  };
  const now = async () => {
    const { payment } = (await (await owner.get(`${PATH}/${id}`)).json()).document;
    const { movements } = await (await owner.get(`/api/v1/stock/movements?productId=${nail.id}`)).json();
    return [payment.credited, payment.balance, movements.map((row: { quantity: string }) => row.quantity)];
  };
  expect(await now()).toEqual(["0.00", "80.00", ["-3.0000"]]);

  await settled(await created(credit(owner, id, ALL)), "rejected");
  expect(await now()).toEqual(["0.00", "80.00", ["-3.0000"]]);

  const part = { ...SOME, lines: [{ position: 1, quantity: "2" }] };
  await settled(await created(credit(owner, id, part)), "accepted");
  expect(await now()).toEqual(["20.00", "60.00", ["2.0000", "-3.0000"]]);
  // The kardex names the note.
  const { movements } = await (await owner.get(`/api/v1/stock/movements?productId=${nail.id}`)).json();
  expect(movements[0].source.document).toEqual({ type: "factura_credit_note", series: "FC01", number: "2" });
  // So does the statement of the customer, which ends in what the list of debts says.
  const { accounts } = await (await owner.get(`/api/v1/receivables/statement?customerId=${customer.id}`)).json();
  expect(accounts).toMatchObject([{ charged: "80.00", collected: "0.00", credited: "20.00", closing: "60.00" }]);
  expect(accounts[0].entries).toMatchObject([
    { kind: "sale", id, balance: "80.00" },
    {
      ...{ kind: "credit", amount: "-20.00", balance: "60.00", dueDate: null, method: null, reference: null },
      documents: [{ type: "factura_credit_note", series: "FC01", number: 2 }],
    },
  ]);
  const { totals } = await (await owner.get("/api/v1/receivables/aging")).json();
  expect(totals).toMatchObject([{ currency: "PEN", total: "60.00" }]);
  const { entries } = await (await owner.get("/api/v1/audit-log?entity=receivable")).json();
  expect(entries).toMatchObject([
    {
      action: "receivable.credited",
      userId: null,
      before: { credited: "0.00" },
      after: { document: "FC01-2", credited: "20.00", toReturn: "0.00" },
    },
    { action: "receivable.created" },
  ]);
});

test("what was credited is not owed in the list of sales", async ({ newClient }) => {
  const { owner, accepted } = await setUp(newClient, { creditLimit: "1000", paymentTermDays: 60 });
  const [soon, later] = [30, 60].map((days) => toLimaDateString(Date.now() + days * 86_400_000));
  const instalments = [
    { amount: "20", dueDate: soon },
    { amount: "60", dueDate: later },
  ];
  const sale = await accepted({ payment: { condition: "credit", instalments } });
  const owes = async () => {
    const { documents, totals } = await (await owner.get(`${PATH}?type=factura`)).json();
    const { payment } = (await (await owner.get(`${PATH}/${sale.id}`)).json()).document;
    expect(documents[0].payment).toMatchObject({ balance: payment.balance, nextDueDate: payment.nextDueDate });
    expect(totals).toMatchObject([{ total: "80.00", balance: payment.balance }]);
    return [payment.balance, payment.nextDueDate];
  };
  const note = async (data: object) => {
    const { id } = await created(credit(owner, sale.id, data));
    const read = async () => (await (await owner.get(`${PATH}/${id}`)).json()).document.status;
    await expect.poll(read, { timeout: 20_000 }).toBe("accepted");
  };
  expect(await owes()).toEqual(["80.00", soon]);
  await note({ ...SOME, lines: [{ position: 1, quantity: "2" }] });
  expect(await owes()).toEqual(["60.00", later]);
  await note({
    ...SOME,
    lines: [
      { position: 1, quantity: "1" },
      { position: 2, quantity: "1" },
    ],
  });
  expect(await owes()).toEqual(["0.00", null]);
  expect((await (await owner.get(`${PATH}?unpaid=true`)).json()).documents).toEqual([]);
});

test("credits a part, until nothing is left", async ({ newClient }) => {
  const { owner, accepted, notesOf } = await setUp(newClient);
  const { id } = await accepted();
  const units = (quantity: string) => ({ ...SOME, lines: [{ position: 1, quantity }] });
  const amount = (value: string) => ({ ...LESS, lines: [{ position: 2, amount: value }] });
  expect(await created(credit(owner, id, units("1")))).toMatchObject({
    total: "10.00",
    lines: [{ position: 1, quantity: "1.0000", unitPrice: "10.0000000", value: "8.47", igv: "1.53" }],
  });
  expect(await created(credit(owner, id, amount("20.50")))).toMatchObject({
    number: 2,
    total: "20.50",
    credits: { reasonCode: "09", returnsGoods: false },
    lines: [{ position: 1, description: "Corte", quantity: "1.0000" }],
  });
  const refused: [object, string][] = [
    [units("2.0001"), "De la línea 1 quedan 2 por devolver."],
    [amount("29.51"), "De la línea 2 quedan 29.50 por acreditar."],
    [ALL, "Este comprobante ya tiene una nota de crédito. Para lo que queda, elige una devolución por ítem."],
  ];
  for (const [data, error] of refused) expect(await errorOf(await credit(owner, id, data))).toEqual([409, error]);
  await created(credit(owner, id, units("2")));
  await created(credit(owner, id, amount("29.50")));
  expect(await errorOf(await credit(owner, id, units("1")))).toEqual([409, "De la línea 1 quedan 0 por devolver."]);
  expect(await notesOf(id)).toHaveLength(4);
});

test("what a new note could take, and the stock it would change", async ({ request, newClient }) => {
  const { tenantId, owner, nail, issue, accepted } = await setUp(newClient, {
    creditLimit: "1000",
    paymentTermDays: 30,
  });
  const read = async (id: string, client = owner) => client.get(`${PATH}/${id}/creditable`);
  const { id } = await accepted({ payment: { condition: "credit" } });
  const { movements } = await (await owner.get(`/api/v1/stock/movements?productId=${nail.id}`)).json();
  const { warehouseId } = movements[0];
  expect(await (await read(id)).json()).toEqual({
    untouched: true,
    returnedAtRegister: false,
    pending: "0.00",
    lines: [
      { position: 1, quantity: "3.0000", total: "30.00", stock: { warehouseId, quantity: "-3.0000" } },
      { position: 2, quantity: "1.0000", total: "50.00", stock: null },
    ],
  });

  const waiting = await created(credit(owner, id, { ...SOME, lines: [{ position: 1, quantity: "2" }] }));
  // Nothing came back yet, but it can no longer be taken.
  await answer(waiting.id, "processing");
  const after = { untouched: false, lines: [{ quantity: "1.0000", total: "10.00" }, { quantity: "1.0000" }] };
  expect(await (await read(id)).json()).toMatchObject({ ...after, pending: "20.00" });
  await answer(waiting.id, "rejected");
  expect(await (await read(id)).json()).toMatchObject({ untouched: true, pending: "0.00" });

  const waitingSale = await issue();
  await answer(waitingSale.id, "processing");
  expect(await errorOf(await read(waitingSale.id))).toEqual([
    409,
    "Solo puedes emitir una nota de crédito de un comprobante que SUNAT aceptó.",
  ]);
  expect(await errorOf(await read(waiting.id))).toEqual([409, "Una nota de crédito no se puede acreditar."]);
  expect(await errorOf(await read(UNKNOWN))).toEqual([404, "Comprobante no encontrado."]);
  expect((await read("x")).status()).toBe(400);
  expect((await read(id, request)).status()).toBe(401);
  for (const role of ["sales", "warehouse", "accountant"] as const) {
    expect((await read(id, await newClient(tenantId, role))).status(), role).toBe(403);
  }
  expect((await read(id, await newClient(newTenantId(), "owner"))).status()).toBe(404);
});

test("a boleta has its own series, and no discounts after the sale", async ({ newClient }) => {
  const { owner, accepted } = await setUp(newClient);
  const { id } = await accepted({ type: "boleta", customerId: null });
  const discount = { ...LESS, lines: [{ position: 1, amount: "1" }] };
  expect(await errorOf(await credit(owner, id, discount))).toEqual([
    409,
    "En una boleta solo puedes acreditar devoluciones y anulaciones.",
  ]);
  expect(await created(credit(owner, id, ALL))).toMatchObject({
    type: "boleta_credit_note",
    series: "BC01",
    number: 1,
    customer: null,
  });
});

test("only of a document that SUNAT accepted", async ({ newClient }) => {
  const { owner, issue, accepted, notesOf } = await setUp(newClient);
  const { id } = await issue();
  const refused = [409, "Solo puedes emitir una nota de crédito de un comprobante que SUNAT aceptó."];
  for (const status of ["pending", "unknown", "rejected", "voided"]) {
    await answer(id, status);
    expect(await errorOf(await credit(owner, id, ALL)), status).toEqual(refused);
  }
  expect(await notesOf(id)).toEqual([]);
  const note = await created(credit(owner, (await accepted()).id, ALL));
  await answer(note.id, "accepted");
  expect(await errorOf(await credit(owner, note.id, ALL))).toEqual([409, "Una nota de crédito no se puede acreditar."]);
  expect(await errorOf(await credit(owner, UNKNOWN, ALL))).toEqual([404, "Comprobante no encontrado."]);
});

test("invalid data", async ({ newClient }) => {
  const { owner, accepted, notesOf } = await setUp(newClient);
  const { id } = await accepted();
  const bad: object[] = [
    {},
    { ...ALL, reasonCode: "08" },
    { ...ALL, reason: " " },
    { ...ALL, reason: "x".repeat(251) },
    // Nobody said whether the goods come back.
    { ...ALL, returnsGoods: undefined },
    { ...ALL, lines: [{ position: 1, quantity: "1" }] },
    { ...ALL, number: 5 },
    { ...ALL, reasonCode: "02" },
    SOME,
    { ...SOME, lines: [] },
    { ...SOME, lines: [{ position: 1, amount: "1" }] },
    { ...SOME, lines: [{ position: 1, quantity: "0" }] },
    { ...SOME, lines: [{ position: 0, quantity: "1" }] },
    { ...SOME, lines: Array(2).fill({ position: 1, quantity: "1" }) },
    { ...LESS, returnsGoods: true, lines: [{ position: 1, amount: "1" }] },
    { ...LESS, lines: [{ position: 1, amount: "1.001" }] },
  ];
  for (const data of bad) {
    expect((await credit(owner, id, data)).status(), JSON.stringify(data).slice(0, 120)).toBe(400);
  }
  expect((await credit(owner, "x", ALL)).status()).toBe(400);
  expect(await errorOf(await credit(owner, id, { ...SOME, lines: [{ position: 3, quantity: "1" }] }))).toEqual([
    404,
    "El comprobante no tiene la línea 3.",
  ]);
  expect(await errorOf(await credit(owner, id, { ...LESS, lines: [{ position: 1, amount: "0.01" }] }))).toEqual([
    409,
    "El importe de la línea 1 es demasiado pequeño para una nota de crédito.",
  ]);
  const withoutKey = await owner.post(`${PATH}/${id}/credit-notes`, { data: ALL });
  expect(await errorOf(withoutKey)).toEqual([400, "Falta la clave de operación (Idempotency-Key)."]);
  expect(await notesOf(id)).toEqual([]);
});

test("only the owner, in their branches and their business", async ({ request, newClient, newBranchClient }) => {
  const { tenantId, north, owner, accepted, notesOf } = await setUp(newClient);
  const { id } = await accepted();
  expect((await credit(request, id, ALL)).status()).toBe(401);
  for (const role of ["sales", "warehouse", "accountant"] as const) {
    expect(await errorOf(await credit(await newClient(tenantId, role), id, ALL)), role).toEqual([
      403,
      "No tienes permiso para hacer esto.",
    ]);
  }
  const stranger = await newClient(newTenantId(), "owner");
  expect(await errorOf(await credit(stranger, id, ALL))).toEqual([404, "Comprobante no encontrado."]);
  const elsewhere = await newBranchClient(tenantId, [north.id], "sales");
  expect(await notesOf(id)).toEqual([]);
  // Who only has another branch does not see it either.
  const note = await created(credit(owner, id, ALL));
  expect((await (await elsewhere.get(`${PATH}?affectedId=${id}`)).json()).total).toBe(0);
  expect((await elsewhere.get(`${PATH}/${note.id}`)).status()).toBe(404);
});

test("once: repeated and simultaneous requests", async ({ newClient }) => {
  const { owner, accepted, notesOf } = await setUp(newClient);
  const { id } = await accepted();
  const key = randomUUID();
  const units = (quantity: string) => ({ ...SOME, lines: [{ position: 1, quantity }] });
  const repeated = await Promise.all([1, 2, 3].map(() => credit(owner, id, units("1"), key)));
  const bodies = await Promise.all(repeated.map((response) => response.json()));
  expect(repeated.map((response) => response.status())).toEqual([201, 201, 201]);
  expect(bodies[1]).toEqual(bodies[0]);
  expect(bodies[2]).toEqual(bodies[0]);
  expect((await credit(owner, id, units("2"), key)).status()).toBe(422);

  const atOnce = await Promise.all([1, 2, 3, 4].map(() => credit(owner, id, units("1.5"))));
  expect(atOnce.map((response) => response.status()).sort()).toEqual([201, 409, 409, 409]);
  expect((await notesOf(id)).map((row: { number: number }) => row.number)).toEqual([2, 1]);
});

test("the list has them next to the sales, and takes them off the totals", async ({ newClient }) => {
  const { owner, accepted } = await setUp(newClient);
  const sale = await accepted();
  const line = { position: 1, quantity: "1" };
  const note = await created(credit(owner, sale.id, { ...SOME, lines: [line] }));
  const search = async (data: object) => {
    const response = await owner.post(`${PATH}/search`, { data });
    expect(response.status(), await response.text()).toBe(200);
    const { documents, total, totals } = await response.json();
    expect(total).toBe(documents.length);
    return { ids: documents.map(({ id }: { id: string }) => id), totals };
  };
  const totals = (documents: number, total: string) => [{ currency: "PEN", documents, total, balance: "0.00" }];
  expect(await search({})).toEqual({ ids: [note.id, sale.id], totals: totals(2, "70.00") });
  expect(await search({ q: "cliente" })).toEqual({ ids: [note.id, sale.id], totals: totals(2, "70.00") });
  expect(await search({ q: "FC01-1" })).toEqual({ ids: [note.id], totals: totals(1, "-10.00") });
  expect(await search({ type: "factura_credit_note" })).toMatchObject({ ids: [note.id] });
  expect(await search({ affectedId: sale.id })).toMatchObject({ ids: [note.id] });
  // It is not paid, so it is neither paid nor owed.
  expect(await search({ unpaid: "false" })).toMatchObject({ ids: [sale.id] });
  expect(await search({ unpaid: "true" })).toEqual({ ids: [], totals: [] });
});
