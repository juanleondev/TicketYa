import { type APIRequestContext, createTwoBranches, errorOf, expect, test } from "./helpers";
import { type Data, daysAgo, post, UNKNOWN } from "./purchase-setup";

const PATH = "/api/v1/refunds";
type NewClient = Parameters<typeof createTwoBranches>[0];

async function setUp(newClient: NewClient) {
  const tenant = await createTwoBranches(newClient);
  const { owner, main } = tenant;
  const customer = await post(owner, "parties", {
    ...{ docType: "ruc", docNumber: "20999999027", name: "Constructora Prueba S.A.", isCustomer: true },
  });
  const documentOf = async (id: string) =>
    (await (await owner.get(`/api/v1/sales-documents/${id}`)).json()).document as Data;
  const accepted = (id: string) =>
    expect.poll(async () => (await documentOf(id)).status, { timeout: 20_000 }).toBe("accepted");
  /** Sold and paid in cash, and then credited: all of it is money of the customer. */
  const credit = async (total: string, change: Data = {}) => {
    const sale = await post(owner, "sales-documents", {
      ...{ branchId: main.id, type: "factura", customerId: customer.id },
      lines: [{ description: "Servicio", quantity: "1", unitPrice: total }],
      payment: { condition: "cash", payments: [{ method: "cash" }] },
      ...change,
    });
    await accepted(sale.id);
    const note = await post(owner, `sales-documents/${sale.id}/credit-notes`, {
      ...{ reasonCode: "06", reason: "Devolvió todo", returnsGoods: false },
    });
    await accepted(note.id);
    return { sale, note };
  };
  const read = async (path = "", client = owner) => {
    const response = await client.get(PATH + path);
    expect(response.status(), await response.text()).toBe(200);
    return response.json();
  };
  const pending = async (query = "", client = owner): Promise<Data[]> =>
    (await read(`/pending${query}`, client)).pending;
  const refund = (creditId: unknown, amount: string, change: Data = {}) =>
    post(owner, "refunds", { creditId, amount, method: "cash", ...change });
  const refused = async (data: Data, client: APIRequestContext = owner) =>
    errorOf(await client.post(PATH, { data, headers: { "Idempotency-Key": crypto.randomUUID() } }));
  return { ...tenant, customer, credit, read, pending, refund, refused, documentOf };
}

const documentName = ({ id, type, series, number }: Data) => ({ id, type, series, number });

test("gives back what a credit note left, in parts, and voids it", async ({ newClient }) => {
  const { owner, main, customer, credit, read, pending, refund, refused } = await setUp(newClient);
  expect(await read("/pending")).toEqual({ page: 1, pageSize: 50, total: 0, pending: [] });
  const { sale, note } = await credit("100");
  const [found] = await pending();
  const about = {
    ...{ creditId: found?.creditId, branchId: main.id, branchName: expect.any(String), currency: "PEN" },
    customer: { id: customer.id, name: "Constructora Prueba S.A.", docNumber: "20999999027" },
    ...{ sale: documentName(sale), creditNote: documentName(note) },
  };
  const money = { toReturn: "100.00", returned: "0.00", pending: "100.00" };
  expect(found).toEqual({ ...about, date: daysAgo(0), soldDate: daysAgo(0), ...money });

  const first = await refund(about.creditId, "30.5", { method: "transfer", reference: " BCP  1 " });
  expect(first).toEqual({
    ...{ ...about, id: expect.any(String), amount: "30.50", method: "transfer", reference: "BCP 1" },
    ...{ refundedDate: daysAgo(0), createdAt: expect.any(String), voidedAt: null, voidReason: null },
  });
  expect(await pending()).toEqual([{ ...found, returned: "30.50", pending: "69.50" }]);
  expect(await refused({ creditId: about.creditId, amount: "69.51", method: "cash" })).toEqual([
    409,
    "Quedan S/ 69.50 por devolver: no puedes registrar S/ 69.51.",
  ]);
  const second = await refund(about.creditId, "69.50");
  expect(await pending()).toEqual([]);
  expect(await refused({ creditId: about.creditId, amount: "0.01", method: "cash" })).toEqual([
    409,
    "Este dinero ya se devolvió.",
  ]);

  const cancel = (data: Data = { reason: "Mal digitado" }) => owner.post(`${PATH}/${first.id}/void`, { data });
  expect((await cancel({ reason: " " })).status()).toBe(400);
  const voided = await (await cancel()).json();
  expect(voided.refund).toEqual({ ...first, voidedAt: expect.any(String), voidReason: "Mal digitado" });
  expect(await errorOf(await cancel())).toEqual([409, "Esta devolución ya está anulada."]);
  expect(await pending()).toMatchObject([{ returned: "69.50", pending: "30.50" }]);

  // Nothing is erased.
  const ids = async (query: string) => (await read(query)).refunds.map(({ id }: Data) => id);
  expect(await ids("")).toEqual([second.id, first.id]);
  expect(await ids("?status=voided")).toEqual([first.id]);
  expect(await ids(`?status=active&customerId=${customer.id}&from=${daysAgo(0)}&to=${daysAgo(0)}`)).toEqual([
    second.id,
  ]);
  expect(await ids(`?to=${daysAgo(1)}`)).toEqual([]);
  expect(await ids(`?customerId=${UNKNOWN}`)).toEqual([]);
  expect((await read(`/${first.id}`)).refund).toEqual(voided.refund);
  const { entries } = await (await owner.get("/api/v1/audit-log?entity=customer_refund")).json();
  expect(entries).toMatchObject([
    { action: "customer_refund.voided", after: { customer: "Constructora Prueba S.A.", voidReason: "Mal digitado" } },
    { action: "customer_refund.registered", after: { amount: "69.50" } },
    { action: "customer_refund.registered", after: { document: "F001-1", currency: "PEN", amount: "30.50" } },
  ]);
});

test("the same request once, and two at the same time never give back more", async ({ newClient }) => {
  const { owner, credit, pending, read } = await setUp(newClient);
  await credit("100");
  const [found] = await pending();
  const data = { creditId: found?.creditId, amount: "60", method: "cash" };
  const send = (key: string) => owner.post(PATH, { data, headers: { "Idempotency-Key": key } });
  const answers = await Promise.all([send(crypto.randomUUID()), send(crypto.randomUUID())]);
  expect(answers.map((answer) => answer.status()).sort()).toEqual([201, 409]);
  expect(await pending()).toMatchObject([{ returned: "60.00", pending: "40.00" }]);

  data.amount = "10";
  const key = crypto.randomUUID();
  const [one, again] = [await send(key), await send(key)];
  expect(await again.json()).toEqual(await one.json());
  expect((await read()).total).toBe(2);
  expect((await owner.post(PATH, { data })).status()).toBe(400);
});

test("refuses what makes no sense", async ({ newClient }) => {
  const { owner, credit, pending, refused, read } = await setUp(newClient);
  await credit("100");
  const good = { creditId: (await pending())[0]?.creditId, amount: "1", method: "cash" };
  const notFound = [404, "No encontramos este dinero por devolver."];
  expect(await refused({ ...good, creditId: UNKNOWN })).toEqual(notFound);
  expect(await refused({ ...good, refundedDate: daysAgo(-1) })).toEqual([
    400,
    "La fecha de la devolución no puede ser futura.",
  ]);
  expect(await refused({ ...good, refundedDate: daysAgo(1) })).toEqual([
    409,
    "La devolución no puede ser anterior a la venta.",
  ]);
  const wrong = [
    ...["0", "-1", "1.001", "x"].map((amount) => ({ amount })),
    ...[{ method: "retention" }, { method: "x" }, { creditId: "x" }, { refundedDate: "2026-02-30" }, { other: 1 }],
  ];
  for (const change of wrong) expect((await refused({ ...good, ...change }))[0], JSON.stringify(change)).toBe(400);
  for (const query of ["?status=x", "?from=x", `?from=${daysAgo(0)}&to=${daysAgo(1)}`, "/pending?branchId=x", "/x"]) {
    expect((await owner.get(PATH + query)).status(), query).toBe(400);
  }
  expect((await owner.get(`${PATH}/${UNKNOWN}`)).status()).toBe(404);
  expect((await owner.post(`${PATH}/${UNKNOWN}/void`, { data: { reason: "Error" } })).status()).toBe(404);
  expect((await read()).total).toBe(0);
});

test("only the owner gives money back, and each one sees their branches", async ({ newClient, newBranchClient }) => {
  const { tenantId, main, north, credit, pending, read, refund, refused } = await setUp(newClient);
  await credit("100");
  // A boleta without a customer.
  await credit("20", { branchId: north.id, type: "boleta", customerId: null });
  const [mine, other] = await pending();
  expect(other).toMatchObject({ customer: null, pending: "20.00", sale: { type: "boleta" } });
  const done = await refund(other?.creditId, "5");
  expect(done.customer).toBeNull();
  expect(await pending(`?branchId=${main.id}`)).toEqual([mine]);
  expect(await pending(`?creditId=${mine?.creditId}`)).toEqual([mine]);
  expect(await pending(`?creditId=${UNKNOWN}`)).toEqual([]);

  const seller = await newBranchClient(tenantId, [main.id], "sales");
  expect(await pending("", seller)).toEqual([mine]);
  expect((await read("", seller)).total).toBe(0);
  expect((await seller.get(`${PATH}/${done.id}`)).status()).toBe(404);
  const accountant = await newClient(tenantId, "accountant");
  expect(await pending("", accountant)).toHaveLength(2);
  const warehouse = await newClient(tenantId, "warehouse");
  for (const path of ["", "/pending", `/${done.id}`]) expect((await warehouse.get(PATH + path)).status()).toBe(403);
  for (const client of [seller, accountant, warehouse]) {
    expect((await refused({ creditId: mine?.creditId, amount: "1", method: "cash" }, client))[0]).toBe(403);
    expect((await client.post(`${PATH}/${done.id}/void`, { data: { reason: "Error" } })).status()).toBe(403);
  }

  const stranger = await setUp(newClient);
  expect(await stranger.pending()).toEqual([]);
  expect((await stranger.owner.get(`${PATH}/${done.id}`)).status()).toBe(404);
  expect((await stranger.refused({ creditId: mine?.creditId, amount: "1", method: "cash" }))[0]).toBe(404);
});
