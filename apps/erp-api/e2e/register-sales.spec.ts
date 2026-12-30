import { randomUUID } from "node:crypto";
import type { FullConfig } from "@playwright/test";
import { type Business, expect, openErp, test, ticketyaSql } from "./ticketya";

/**
 * From the register to the stock of the ERP, through the real API of TicketYa and its queue. What comes
 * repeated, out of order or wrong is in test/register-sales.test.ts.
 */
async function setUp(config: FullConfig, business: Business) {
  const { tenantId, owner } = business;
  await openErp(business);
  const read = async (path: string) => {
    const response = await owner.erp.get(path);
    expect(response.status(), await response.text()).toBe(200);
    return response.json();
  };
  const post = async (path: string, data: object) => {
    const response = await owner.erp.post(path, { data, headers: { "Idempotency-Key": randomUUID() } });
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  };
  const sql = (text: string) => ticketyaSql(config, text);

  const { registers } = await (await owner.pos.get("/api/v1/admin/registers")).json();
  const [register] = registers;
  const activated = await owner.pos.post(`/api/v1/admin/registers/${register.id}/activate`);
  expect(activated.status()).toBe(200);
  const headers = { Authorization: `Bearer ${(await activated.json()).deviceToken}` };
  const pos = await (await owner.pos.get("/api/v1/pos/bootstrap", { headers })).json();

  // The copy that TicketYa's catalog source makes, written by hand: ticketya-catalog.spec.ts tests the real one.
  const [unit] = (await read("/api/v1/units")).units;
  const { product } = await post("/api/v1/products", { name: "Taladro percutor", unitId: unit.id });
  const [connector, copy] = [randomUUID(), randomUUID()];
  await sql(
    `INSERT INTO connector (id, tenant_id, name, type, config, status, created_at, updated_at) VALUES ('${connector}', '${tenantId}', 'ERP', 'rest_api', '{"provider":"erp","revision":0}', 'active', 0, 0)`,
  );
  await sql(
    `INSERT INTO product (id, tenant_id, connector_id, external_id, name, price, search_text, version, created_at, updated_at) VALUES ('${copy}', '${tenantId}', '${connector}', '${product.id}', 'Taladro percutor', 25990, 'taladro', 1, 0, 0)`,
  );

  let number = 0;
  /** With `lines` of free text, besides the drill. */
  const sell = async (quantity: number, lines = 1, more: object = {}) => {
    number += 1;
    const item = { id: randomUUID(), description: "Taladro percutor", quantity, unitPrice: 25_990, discount: 990 };
    const extras = Array.from({ length: lines }, () => {
      const description = lines === 1 ? "Broca" : "ñ".repeat(300);
      return { id: randomUUID(), productId: null, description, quantity: 1, unitPrice: 500, discount: 0 };
    });
    const amount = quantity * 25_990 - 990 + 500 * lines;
    const cash = pos.paymentMethods.find((method: { kind: string }) => method.kind === "cash");
    const note = {
      id: randomUUID(),
      storeId: pos.store.id,
      registerId: register.id,
      series: pos.register.series,
      number,
      sellerId: owner.id,
      items: [{ ...item, productId: copy }, ...extras],
      payments: [{ id: randomUUID(), paymentMethodId: cash.id, amount }],
      issuedAt: new Date().toISOString(),
      ...more,
    };
    const response = await owner.pos.post("/api/v1/pos/sale-notes", { headers, data: { saleNotes: [note] } });
    expect(await response.json()).toEqual({ accepted: [note.id], rejected: [] });
    return note.id;
  };
  const voidSale = async (id: string) => {
    const data = { reason: "El cliente devolvió la compra" };
    expect((await owner.pos.post(`/api/v1/admin/sale-notes/${id}/void`, { data })).status()).toBe(200);
  };
  const movements = async () =>
    (await read("/api/v1/stock/movements")).movements.map(
      (row: { quantity: string; balance: string; reason: string }) => `${row.reason} ${row.quantity} = ${row.balance}`,
    );
  const sources = async () =>
    (await read("/api/v1/stock/movements")).movements.map(({ source }: { source: object }) => source);
  const unconfirmed = async () =>
    (await sql(`SELECT id FROM domain_event WHERE tenant_id = '${tenantId}' AND confirmed_at IS NULL`)).length;
  const branch = (await read("/api/v1/branches")).branches[0];
  const link = async (storeId: string) =>
    expect((await owner.erp.patch(`/api/v1/branches/${branch.id}`, { data: { storeId } })).status()).toBe(200);
  const actions = async () =>
    (await read("/api/v1/audit-log?entity=register_sale")).entries.map(({ action }: { action: string }) => action);
  const { series } = pos.register;
  const sales = async (query = "") => (await read(`/api/v1/register-sales${query}`)).sales;
  const issue = (id: string, data: object = {}) =>
    owner.erp.post(`/api/v1/register-sales/${id}/document`, { data, headers: { "Idempotency-Key": randomUUID() } });
  const retry = (id: string) => owner.erp.post(`/api/v1/register-sales/${id}/retry`);
  /** What the owner does in "Ítems sin catálogo". */
  const linkItem = async (note: string, productId: string | null) => {
    const [item] = await sql(`SELECT id FROM sale_note_item WHERE sale_note_id = '${note}' AND is_unlisted = 1`);
    const path = `/api/v1/admin/unlisted-items/${item?.[0]}/reconcile`;
    expect((await owner.pos.post(path, { data: { productId } })).status()).toBe(200);
  };
  return {
    copy,
    product,
    linkItem,
    read,
    sales,
    retry,
    issue,
    post,
    series,
    sql,
    sell,
    voidSale,
    movements,
    sources,
    unconfirmed,
    actions,
    link: () => link(pos.store.id),
  };
}

const soon = { timeout: 30_000 };

test("a sale takes its stock once and its void gives it back, and TicketYa stops sending them", async ({
  newBusiness,
}, { config }) => {
  const business = await newBusiness();
  const { tenantId } = business;
  const { series, sql, sell, voidSale, movements, sources, unconfirmed, link } = await setUp(config, business);
  await link();
  const id = await sell(2);
  await expect.poll(movements, soon).toEqual(["sale -2.0000 = -2.0000"]);
  expect(await sources()).toMatchObject([
    { type: "sale_note", id, document: { type: "sale_note", series, number: "1" } },
  ]);
  await expect.poll(unconfirmed, soon).toBe(0);

  // As if the confirmation had been lost: TicketYa sends the same message again, and gets it confirmed again.
  await sql(`UPDATE domain_event SET confirmed_at = NULL, next_delivery_at = 1 WHERE tenant_id = '${tenantId}'`);
  await sell(1);
  await expect.poll(unconfirmed, soon).toBe(0);
  expect(await movements()).toEqual(["sale -1.0000 = -3.0000", "sale -2.0000 = -2.0000"]);

  await voidSale(id);
  await expect.poll(async () => (await movements())[0], soon).toBe("sale 2.0000 = -1.0000");
  await expect.poll(unconfirmed, soon).toBe(0);
});

test("a sale of a store without a branch is kept, and takes its stock after linking it", async ({ newBusiness }, {
  config,
}) => {
  const { read, sales, retry, sell, movements, unconfirmed, actions, link } = await setUp(config, await newBusiness());
  const id = await sell(3);
  await expect.poll(unconfirmed, soon).toBe(0);
  expect(await actions()).toEqual(["register_sale.received"]);
  expect(await movements()).toEqual([]);
  const [waiting] = await sales("?status=waiting");
  expect(waiting).toMatchObject({ saleNoteId: id, waitingReason: "no_branch", branchId: null, total: "774.80" });
  const refused = await retry(waiting.id);
  expect(refused.status()).toBe(409);
  expect((await refused.json()).error).toContain("no está enlazada a ninguna sucursal");

  await link();
  await expect.poll(movements, soon).toEqual(["sale -3.0000 = -3.0000"]);
  expect(await actions()).toEqual(["register_sale.settled", "register_sale.received"]);
  const { sale } = await read(`/api/v1/register-sales/${waiting.id}`);
  expect(sale).toMatchObject({
    ...{ status: "to_invoice", waitingReason: null, needsReview: true, seller: "Rosa Peña" },
    items: [
      { description: "Taladro percutor", problem: null },
      { description: "Broca", problem: "free_text" },
    ],
    payments: [{ kind: "cash", amount: "774.80" }],
  });
  expect((await retry(waiting.id)).status()).toBe(409);
});

test("linking a free-text item takes its stock, and removing the link gives it back", async ({ newBusiness }, {
  config,
}) => {
  const { copy, product, linkItem, read, sales, sell, movements, unconfirmed, actions, link } = await setUp(
    config,
    await newBusiness(),
  );
  await link();
  const note = await sell(1);
  await expect.poll(movements, soon).toEqual(["sale -1.0000 = -1.0000"]);
  await expect.poll(async () => (await sales("?needsReview=true")).length, soon).toBe(1);

  await linkItem(note, copy);
  await expect.poll(movements, soon).toEqual(["sale -1.0000 = -2.0000", "sale -1.0000 = -1.0000"]);
  expect(await sales("?needsReview=true")).toEqual([]);
  const [sale] = await sales();
  const [, line] = (await read(`/api/v1/register-sales/${sale.id}`)).sale.items;
  expect(line).toMatchObject({ description: "Broca", problem: null, productId: product.id });

  await linkItem(note, null);
  await expect.poll(async () => (await movements())[0], soon).toBe("sale 1.0000 = -1.0000");
  await expect.poll(unconfirmed, soon).toBe(0);
  expect((await actions()).filter((action: string) => action === "register_sale.item_linked")).toHaveLength(2);
});

test("a sale too big for the queue arrives whole", async ({ newBusiness }, { config }) => {
  const { read, sales, sell, movements, unconfirmed, link } = await setUp(config, await newBusiness());
  await link();
  // More than 128 KB.
  const id = await sell(1, 299);
  await expect.poll(movements, soon).toEqual(["sale -1.0000 = -1.0000"]);
  await expect.poll(unconfirmed, soon).toBe(0);
  const [saved] = await sales();
  expect(saved).toMatchObject({ saleNoteId: id, total: "1745.00" });
  expect((await read(`/api/v1/register-sales/${saved.id}`)).sale.items).toHaveLength(300);
});

test("the daily check compares the sales of TicketYa with those of the ERP", async ({ newBusiness }, { config }) => {
  const business = await newBusiness();
  const { read, series, sql, sell, unconfirmed, link } = await setUp(config, business);
  await link();
  const soldAt = new Date(Date.now() - 3_600_000).toISOString();
  // The business has the ERP from before it.
  await sql(`UPDATE tenant_settings SET erp_enabled_at = 1 WHERE tenant_id = '${business.tenantId}'`);
  const id = await sell(1, 1, { issuedAt: soldAt });
  await expect.poll(unconfirmed, soon).toBe(0);
  const path = "/api/v1/register-sales/differences";
  const side = { sales: 1, total: "255.00" };
  expect(await read(path)).toMatchObject({
    days: [{ registers: side, erp: side, differences: 0 }],
    differences: [],
  });

  // One that never got to the ERP, though TicketYa believes so, and another one that was changed.
  const received = Date.now() - 3_600_000;
  const lost = randomUUID();
  await sql(
    `INSERT INTO sale_note (id, tenant_id, store_id, register_id, series, number, seller_id, subtotal, items_discount, discount, total, status, issued_at, received_at, created_at, updated_at) SELECT '${lost}', tenant_id, store_id, register_id, series, 99, seller_id, 700, 0, 0, 700, 'issued', issued_at, ${received}, created_at, updated_at FROM sale_note WHERE id = '${id}'`,
  );
  await sql(`UPDATE sale_note SET total = 25400 WHERE id = '${id}'`);
  const { days, differences } = await read(path);
  expect(days).toMatchObject([{ registers: { sales: 2, total: "261.00" }, erp: side, differences: 2 }]);
  expect(differences).toHaveLength(2);
  expect(differences).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "not_arrived", saleNoteId: lost, series, number: 99, registerTotal: "7.00" }),
      expect.objectContaining({ kind: "other_total", registerTotal: "254.00", erpTotal: "255.00" }),
    ]),
  );

  for (const query of ["from=2026-12-02&to=2026-12-01", "from=2026-01-01&to=2026-12-01", "from=x", "branchId=x"]) {
    expect((await business.owner.erp.get(`${path}?${query}`)).status(), query).toBe(400);
  }
  const other = await newBusiness();
  await openErp(other);
  expect(await (await other.owner.erp.get(path)).json()).toMatchObject({ days: [], differences: [] });
});

test("nobody else reads the register sales, and invalid filters are refused", async ({ newBusiness, newPerson }, {
  config,
}) => {
  const business = await newBusiness();
  const { sales, sell, unconfirmed, retry } = await setUp(config, business);
  await sell(1);
  await expect.poll(unconfirmed, soon).toBe(0);
  const [waiting] = await sales();
  for (const query of ["status=lost", "number=nv-x", "from=2026-12-02&to=2026-12-01", "branchId=x", "pageSize=1000"]) {
    expect((await business.owner.erp.get(`/api/v1/register-sales?${query}`)).status(), query).toBe(400);
  }
  expect((await retry(randomUUID())).status()).toBe(404);
  const stranger = await newPerson("Luis Soto");
  expect((await stranger.erp.get(`/api/v1/register-sales/${waiting.id}`)).status()).toBe(401);
  const other = await newBusiness();
  await openErp(other);
  expect((await other.owner.erp.get(`/api/v1/register-sales/${waiting.id}`)).status()).toBe(404);
  expect((await (await other.owner.erp.get("/api/v1/register-sales")).json()).total).toBe(0);
});

test("the boleta or factura asked for at the register is issued once, and a wrong RUC waits for someone", async ({
  newBusiness,
}, { config }) => {
  const erp = await setUp(config, await newBusiness());
  const { read, sales, sell, issue, retry, post, movements, unconfirmed, voidSale, link } = erp;
  await link();
  const named = await sell(1, 1, { requestedDocument: "boleta" });
  const customer = { docType: "ruc", docNumber: "20999999999", name: "Cliente S.A.C." };
  const wrong = await sell(1, 1, { requestedDocument: "factura", customer });
  const find = async (saleNoteId: string) =>
    (await sales()).find((sale: { saleNoteId: string }) => sale.saleNoteId === saleNoteId);
  await expect.poll(async () => (await find(named))?.status, soon).toBe("invoiced");
  await expect.poll(async () => (await find(wrong))?.documentProblem?.code, soon).toBe("customer");
  await expect.poll(unconfirmed, soon).toBe(0);
  expect(await movements()).toHaveLength(2);

  const issued = await find(named);
  const { document } = await read(`/api/v1/sales-documents/${issued.document.id}`);
  expect(document).toMatchObject({ type: "boleta", number: 1, total: "255.00", payment: { balance: "0.00" } });

  const waiting = await find(wrong);
  expect(waiting.documentProblem.message).toBe("El RUC del cliente no es válido.");
  expect((await sales("?awaitingDocument=true")).map(({ id }: { id: string }) => id)).toEqual([waiting.id]);
  expect((await issue(waiting.id)).status()).toBe(409);
  expect((await issue(waiting.id, { type: "nota" })).status()).toBe(400);
  const data = { docType: "ruc", docNumber: "20999999027", name: "Cliente S.A.C.", isCustomer: true };
  const { party } = await post("/api/v1/parties", data);
  const fixed = await issue(waiting.id, { customerId: party.id });
  expect(fixed.status(), await fixed.text()).toBe(201);
  expect((await fixed.json()).sale).toMatchObject({
    ...{ status: "invoiced", documentProblem: null, document: { type: "factura", number: 1 } },
  });
  expect((await issue(waiting.id)).status()).toBe(409);
  expect((await retry(waiting.id)).status()).toBe(409);
  expect(await movements()).toHaveLength(2);

  // Its credit note goes out by itself, and the goods come back when SUNAT accepts it.
  await voidSale(named);
  await expect.poll(async () => (await find(named))?.status, soon).toBe("voided");
  expect(await movements()).toHaveLength(3);
  const { documents } = await read(`/api/v1/sales-documents?affectedId=${issued.document.id}`);
  expect(documents).toMatchObject([{ type: "boleta_credit_note", status: "accepted", total: "255.00" }]);
  expect((await read("/api/v1/refunds/pending")).total).toBe(0);
});

test("a sale whose document SUNAT rejects can be issued again, also after closing the first one", async ({
  newBusiness,
}, { config }) => {
  const business = await newBusiness();
  const erp = await setUp(config, business);
  const { read, sales, sell, issue, post, movements, link, actions, voidSale } = erp;
  const { owner } = business;
  await link();
  const customer = { docType: "ruc", docNumber: "20999999027", name: "Cliente [sunat:rejected]" };
  const note = await sell(1, 1, { requestedDocument: "factura", customer });
  const current = async () => (await sales())[0];
  await expect.poll(async () => (await current())?.documentProblem?.code, soon).toBe("document");
  const waiting = await current();
  expect(waiting).toMatchObject({ saleNoteId: note, status: "to_invoice", document: null });
  expect(waiting.documentProblem.message).toMatch(/^SUNAT rechazó la factura F001-1\./);
  expect((await sales("?awaitingDocument=true")).map(({ id }: { id: string }) => id)).toEqual([waiting.id]);

  const [first] = (await read("/api/v1/sales-documents")).documents;
  const close = (data: object) =>
    owner.erp.post(`/api/v1/sales-documents/${first.id}/close`, {
      data,
      headers: { "Idempotency-Key": randomUUID() },
    });
  const { party } = await post("/api/v1/parties", {
    ...{ docType: "ruc", docNumber: "20999999108", name: "Constructora Prueba S.A.", isCustomer: true },
  });
  const again = await issue(waiting.id, { customerId: party.id });
  expect(again.status(), await again.text()).toBe(201);
  const closed = await close({ as: "superseded", reason: "Se emitió otra", checkedInSunat: false });
  expect(closed.status(), await closed.text()).toBe(200);
  expect(await current()).toMatchObject({ status: "invoiced", document: { series: "F001", number: 2 } });
  expect(await movements()).toHaveLength(1);
  expect((await read("/api/v1/refunds/pending")).total).toBe(0);
  expect(await actions()).toContain("register_sale.reopened");

  await voidSale(note);
  await expect.poll(async () => (await current())?.status, soon).toBe("voided");
  expect((await movements())[0]).toBe("sale 1.0000 = 0.0000");
});

test("TicketYa gets the number and the state of each document, without anyone asking", async ({ newBusiness }, {
  config,
}) => {
  const { sales, sell, issue, sql, voidSale, link } = await setUp(config, await newBusiness());
  /** What TicketYa has saved of the document of a sale. */
  const told = async (id: string) => {
    const [row] = await sql(`SELECT revision, state, status FROM sale_document WHERE sale_note_id = '${id}'`);
    return row ? { revision: row[0] as number, state: row[1], ...JSON.parse(String(row[2])) } : undefined;
  };
  // Before its store has a branch it is already known that it will have one.
  const boleta = await sell(1, 1, { requestedDocument: "boleta" });
  await expect.poll(async () => (await told(boleta))?.state, soon).toBe("pending");
  const asked = await told(boleta);
  expect(asked).toMatchObject({ document: { type: "boleta", number: null, total: 25_500 }, void: null });
  await link();
  await expect.poll(async () => (await told(boleta))?.state, soon).toBe("accepted");
  const accepted = await told(boleta);
  expect(accepted).toMatchObject({ document: { series: "B001", number: 1, total: 25_500, reason: null } });
  expect(accepted?.revision).toBeGreaterThan(asked?.revision ?? 0);

  // One that cannot be issued, until someone does it in the ERP.
  const customer = { docType: "dni", docNumber: "123", name: "Ana Prueba" };
  const wrong = await sell(1, 1, { requestedDocument: "boleta", customer });
  await expect.poll(async () => (await told(wrong))?.state, soon).toBe("in_review");
  expect((await told(wrong))?.document.reason).toBe("El DNI del cliente no es válido.");
  const [waiting] = await sales("?awaitingDocument=true");
  expect((await issue(waiting.id, { customerId: null })).status()).toBe(201);
  await expect.poll(async () => (await told(wrong))?.state, soon).toBe("accepted");
  expect((await told(wrong))?.document).toMatchObject({ number: 2, reason: null });

  // Its credit note voids it. While SUNAT answers it is `pending`, which can be too short to be seen here.
  await voidSale(boleta);
  await expect.poll(async () => (await told(boleta))?.void?.state, soon).toBe("accepted");
  expect((await told(boleta))?.creditNotes).toMatchObject([{ number: 1, amount: 25_500, state: "accepted" }]);

  const note = await sell(1);
  await voidSale(note);
  await expect.poll(async () => (await told(note))?.void?.state, soon).toBe("accepted");
  expect((await told(note))?.document).toBeNull();
});

test("a register finds the name behind a RUC or DNI in the ERP", async ({ newBusiness }, { config }) => {
  const business = await newBusiness();
  const { post } = await setUp(config, business);
  const { registers } = await (await business.owner.pos.get("/api/v1/admin/registers")).json();
  const activated = await business.owner.pos.post(`/api/v1/admin/registers/${registers[0].id}/activate`);
  const headers = { Authorization: `Bearer ${(await activated.json()).deviceToken}` };
  const find = async (docType: string, docNumber: string) =>
    (await business.owner.pos.post("/api/v1/pos/customer-name", { headers, data: { docType, docNumber } })).json();
  expect(await find("ruc", "20999999019")).toEqual({ status: "found", name: "EMPRESA DE PRUEBA 901 S.A.C." });
  await post("/api/v1/parties", { docType: "ruc", docNumber: "20999999019", name: "Constructora", isCustomer: true });
  expect(await find("ruc", "20999999019")).toEqual({ status: "found", name: "Constructora" });
  expect(await find("dni", "12345404")).toEqual({ status: "not_found" });
  expect(await find("dni", "12345500")).toEqual({ status: "unavailable" });
});
