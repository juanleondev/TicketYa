import { type APIRequestContext, createTwoBranches, errorOf, expect, test } from "./helpers";
import { type Data, daysAgo, post, UNKNOWN } from "./purchase-setup";

const STATEMENT = "/api/v1/receivables/statement";
const AGING = "/api/v1/receivables/aging";
type NewClient = Parameters<typeof createTwoBranches>[0];

async function setUp(newClient: NewClient) {
  const tenant = await createTwoBranches(newClient);
  const { owner, main } = tenant;
  await owner.put(`/api/v1/exchange-rates/${daysAgo(0)}`, { data: { buy: "3.7", sell: "3.75" } });
  const addCustomer = (docNumber: string, name: string) =>
    post(owner, "parties", {
      ...{ docType: "ruc", docNumber, name, isCustomer: true },
      ...{ paymentTermDays: 60, creditLimit: "100000" },
    });
  const customer = await addCustomer("20999999027", "Constructora Prueba S.A.");
  const other = await addCustomer("20999999108", "Otra Prueba S.A.");
  const sell = (total: string, change: Data = {}) =>
    post(owner, "sales-documents", {
      ...{ branchId: main.id, type: "factura", customerId: customer.id },
      lines: [{ description: "Servicio", quantity: "1", unitPrice: total }],
      payment: { condition: "credit" },
      ...change,
    });
  const collect = (documents: [{ id: string }, string][], change: Data = {}) =>
    post(owner, "collections", {
      ...{ customerId: customer.id, method: "transfer" },
      documents: documents.map(([{ id }, amount]) => ({ documentId: id, amount })),
      ...change,
    });
  const cancel = async (id: string) => {
    const response = await owner.post(`/api/v1/collections/${id}/void`, { data: { reason: "Mal digitado" } });
    expect(response.status()).toBe(200);
  };
  const read = async (path: string, query: Data = {}, client: APIRequestContext = owner) => {
    const response = await client.get(path, { params: query as Record<string, string> });
    expect(response.status(), await response.text()).toBe(200);
    return response.json();
  };
  const statement = (query: Data = {}, client = owner) =>
    read(STATEMENT, { customerId: customer.id, ...query }, client);
  const aging = (query: Data = {}, client = owner) => read(AGING, query, client);
  return { ...tenant, customer, other, sell, collect, cancel, statement, aging };
}

const buckets = (total: string, change: object = {}) => ({
  ...{ notDue: total, days1to30: "0.00", days31to60: "0.00", days61to90: "0.00", over90: "0.00" },
  ...{ overdue: "0.00", total },
  ...change,
});

test("the statement adds up: sales, payments and what is owed, without what was voided", async ({ newClient }) => {
  const { customer, sell, collect, cancel, statement, aging } = await setUp(newClient);
  expect(await statement()).toEqual({
    customer: { id: customer.id, name: "Constructora Prueba S.A.", docNumber: "20999999027" },
    from: daysAgo(89),
    to: daysAgo(0),
    accounts: [],
  });
  const [first, second] = [await sell("100"), await sell("50.50")];
  // Paid with the sale: it never was a debt.
  await sell("999", { payment: { condition: "cash", payments: [{ method: "cash" }] } });
  const paid = await collect(
    [
      [first, "100"],
      [second, "20.25"],
    ],
    { reference: "BCP 1" },
  );
  const wrong = await collect([[second, "30.25"]], { method: "cash" });
  await cancel(wrong.id);
  const dollars = await sell("10", { currency: "USD" });

  const documents = [1, 2].map((number) => ({ type: "factura", series: "F001", number }));
  const sale = { kind: "sale", date: daysAgo(0), dueDate: daysAgo(-60), instalments: 1, method: null, reference: null };
  const money = { date: daysAgo(0), dueDate: null, instalments: null, reference: null };
  const { accounts } = await statement();
  expect(accounts).toEqual([
    {
      ...{
        currency: "PEN",
        opening: "0.00",
        charged: "150.50",
        collected: "120.25",
        credited: "0.00",
        closing: "30.25",
      },
      entries: [
        { ...sale, id: first.id, documents: [documents[0]], amount: "100.00", balance: "100.00" },
        { ...sale, id: second.id, documents: [documents[1]], amount: "50.50", balance: "150.50" },
        {
          ...{ ...money, kind: "collection", id: paid.id, documents, method: "transfer", reference: "BCP 1" },
          ...{ amount: "-120.25", balance: "30.25" },
        },
      ],
    },
    {
      ...{ currency: "USD", opening: "0.00", charged: "10.00", collected: "0.00", credited: "0.00", closing: "10.00" },
      entries: [
        { ...sale, id: dollars.id, documents: [{ ...documents[0], number: 4 }], amount: "10.00", balance: "10.00" },
      ],
    },
  ]);
  // The same that the list of debts says.
  const { debtors } = await aging();
  expect(debtors.map(({ currency, total }: Data) => [currency, total])).toEqual([
    ["PEN", "30.25"],
    ["USD", "10.00"],
  ]);
});

test("the period, and what was owed before it", async ({ newClient }) => {
  const { owner, customer, sell, collect, statement } = await setUp(newClient);
  await collect([[await sell("100"), "40"]]);
  const later = { from: daysAgo(-1), to: daysAgo(-1) };
  expect((await statement(later)).accounts).toEqual([
    {
      currency: "PEN",
      opening: "60.00",
      charged: "0.00",
      collected: "0.00",
      credited: "0.00",
      closing: "60.00",
      entries: [],
    },
  ]);
  expect((await statement({ to: daysAgo(1) })).accounts).toEqual([]);
  expect((await statement({ from: daysAgo(0) })).accounts[0]).toMatchObject({ opening: "0.00", closing: "60.00" });

  const refused = async (query: Data) => {
    const response = await owner.get(STATEMENT, {
      params: { customerId: customer.id, ...(query as Record<string, string>) },
    });
    return errorOf(response);
  };
  const order = [400, "La fecha inicial debe ser anterior a la final."];
  expect(await refused({ from: "2026-02-02", to: "2026-02-01" })).toEqual(order);
  expect(await refused({ from: daysAgo(-5) })).toEqual(order);
  expect(await refused({ from: "2025-01-01", to: "2026-01-02" })).toEqual([
    400,
    "El periodo puede ser de un año como máximo.",
  ]);
  expect((await statement({ from: "2024-01-01", to: "2024-12-31" })).accounts).toEqual([]);
  expect(await refused({ customerId: UNKNOWN })).toEqual([404, "Cliente no encontrado."]);
  for (const query of [{ customerId: "x" }, { branchId: "x" }, { from: "2026-02-30" }, { to: "ayer" }]) {
    expect((await refused(query))[0], JSON.stringify(query)).toBe(400);
  }
  expect((await owner.get(STATEMENT)).status()).toBe(400);
});

test("debts of each customer, first the oldest, with instalments", async ({ newClient }) => {
  const { owner, customer, other, sell, collect, aging } = await setUp(newClient);
  const instalments = [
    { amount: "30", dueDate: daysAgo(-10) },
    { amount: "70", dueDate: daysAgo(-40) },
  ];
  const parts = await sell("100", { payment: { condition: "credit", instalments } });
  await sell("5", { customerId: other.id, payment: { condition: "credit", days: 7 } });
  await sell("8", { currency: "USD" });
  const mine = { customer: { id: customer.id, name: "Constructora Prueba S.A.", docNumber: "20999999027" } };
  const theirs = {
    ...{ customer: { id: other.id, name: "Otra Prueba S.A.", docNumber: "20999999108" } },
    ...{ currency: "PEN", oldestDueDate: daysAgo(-7), ...buckets("5.00") },
  };
  expect(await aging()).toEqual({
    ...{ page: 1, pageSize: 50, total: 3, today: daysAgo(0) },
    totals: [
      { currency: "PEN", ...buckets("105.00") },
      { currency: "USD", ...buckets("8.00") },
    ],
    debtors: [
      theirs,
      { ...mine, currency: "PEN", oldestDueDate: daysAgo(-10), ...buckets("100.00") },
      { ...mine, currency: "USD", oldestDueDate: daysAgo(-60), ...buckets("8.00") },
    ],
  });
  // The list of sales says the same day.
  const nextDue = async () => {
    const response = await owner.get("/api/v1/sales-documents", { params: { customerId: customer.id } });
    const { documents } = await response.json();
    return documents.find(({ id }: Data) => id === parts.id).payment.nextDueDate;
  };
  expect(await nextDue()).toBe(daysAgo(-10));
  // The first instalment is paid first.
  await collect([[parts, "30"]]);
  expect(await nextDue()).toBe(daysAgo(-40));
  await collect([[parts, "0.01"]]);
  const pen = await aging({ customerId: customer.id, currency: "PEN" });
  expect(pen.debtors).toEqual([{ ...mine, currency: "PEN", oldestDueDate: daysAgo(-40), ...buckets("69.99") }]);
  await collect([[parts, "69.99"]]);
  expect(await nextDue()).toBeNull();
  expect((await aging({ customerId: customer.id, currency: "PEN" })).total).toBe(0);
  // Totals are of every page.
  expect(await aging({ pageSize: 1, page: 2 })).toMatchObject({
    ...{ total: 2, totals: [{ total: "5.00" }, { total: "8.00" }] },
    debtors: [{ currency: "USD" }],
  });
  // Nothing is due yet.
  expect(await aging({ status: "overdue" })).toMatchObject({ total: 0, totals: [], debtors: [] });
  for (const query of ["?status=x", "?currency=EUR", "?customerId=x", "?branchId=x", "?page=0"]) {
    expect((await owner.get(AGING + query)).status(), query).toBe(400);
  }
});

test("each one sees their branches, and never another business", async ({ newClient, newBranchClient }) => {
  const { tenantId, main, north, customer, sell, collect, statement, aging } = await setUp(newClient);
  await sell("100");
  await collect([[await sell("20", { branchId: north.id }), "5"]]);
  const seller = await newBranchClient(tenantId, [main.id], "sales");
  expect((await statement({}, seller)).accounts[0]).toMatchObject({ closing: "100.00", collected: "0.00" });
  expect((await aging({}, seller)).totals).toMatchObject([{ total: "100.00" }]);
  expect((await statement({ branchId: north.id })).accounts[0]).toMatchObject({ closing: "15.00" });
  expect((await aging({ branchId: north.id })).totals).toMatchObject([{ total: "15.00" }]);
  const accountant = await newClient(tenantId, "accountant");
  expect((await statement({}, accountant)).accounts[0]).toMatchObject({ closing: "115.00" });
  expect((await aging({}, accountant)).totals).toMatchObject([{ total: "115.00" }]);

  const query = `?customerId=${customer.id}`;
  for (const path of [STATEMENT, AGING]) {
    expect((await seller.get(`${path}${query}&branchId=${north.id}`)).status()).toBe(403);
    const warehouse = await newClient(tenantId, "warehouse");
    expect(await errorOf(await warehouse.get(path + query))).toEqual([403, "No tienes permiso para hacer esto."]);
  }
  const { owner: stranger } = await createTwoBranches(newClient);
  expect((await stranger.get(STATEMENT + query)).status()).toBe(404);
  expect((await aging({}, stranger)).total).toBe(0);
});
