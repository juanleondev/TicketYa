import { randomUUID } from "node:crypto";
import { toLimaDateString } from "@ticketya/shared";
import { type APIRequestContext, COMPANY, createTwoBranches, errorOf, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/despatch-guides";
const UNKNOWN = "01900000-0000-7000-8000-00000000ffff";
const CARRIER = "20999999001";
const inDays = (days: number) => toLimaDateString(Date.now() + days * 86_400_000);
const PLACE = { address: "Av. Principal 100", ubigeo: "150101" };
const DRIVER = { idType: "dni", idNumber: "87654321", firstNames: "Luis", lastNames: "Prueba", licence: "Q87654321" };
type NewClient = Parameters<typeof createTwoBranches>[0];

const send = (client: APIRequestContext, path: string, data: object, key: string = randomUUID()) =>
  client.post(path, { data, headers: { "Idempotency-Key": key } });
const issue = (client: APIRequestContext, data: object, key?: string) => send(client, PATH, data, key);

async function post(client: APIRequestContext, path: string, data: object) {
  const response = await send(client, `/api/v1/${path}`, data);
  expect(response.status(), await response.text()).toBe(201);
  return Object.values(await response.json())[0] as { id: string } & Record<string, unknown>;
}

async function issued(client: APIRequestContext, data: object) {
  const response = await issue(client, data);
  expect(response.status(), await response.text()).toBe(201);
  return response.json();
}

/** Until SUNAT, which here is the fake, says it. */
async function until(client: APIRequestContext, id: string, status: string) {
  const now = async () => (await (await client.get(`${PATH}/${id}`)).json()).guide.status;
  await expect.poll(now, { timeout: 20_000 }).toBe(status);
}

/** Two branches with their address, two products and two customers. */
async function setUp(newClient: NewClient) {
  const tenant = await createTwoBranches(newClient);
  const { owner, main, north } = tenant;
  await owner.patch("/api/v1/company", { data: PLACE });
  const { units } = await (await owner.get("/api/v1/units")).json();
  const unit = units.find((row: { sunatCode: string }) => row.sunatCode === "NIU");
  const nail = await post(owner, "products", { name: "Clavo 2 pulgadas", sku: "CLA-2", unitId: unit.id });
  const bolt = await post(owner, "products", { name: "Perno", unitId: unit.id });
  const add = (data: object) => post(owner, "parties", { isCustomer: true, ...data });
  const business = await add({ docType: "ruc", docNumber: "20999999027", name: "Constructora Prueba S.A." });
  const person = await add({ docType: "dni", docNumber: "12345678", name: "Rosa Prueba" });
  const guide = (more: object = {}) => ({
    branchId: main.id,
    recipientId: business.id,
    reason: { kind: "sale" },
    transportDate: inDays(0),
    transport: { kind: "private", plate: "abc-123", driver: DRIVER },
    grossWeight: { value: "12.5" },
    packages: 3,
    destination: { address: "Jr. Obra 5", ubigeo: "150102" },
    lines: [{ productId: nail.id, quantity: "2" }],
    ...more,
  });
  const sell = (more: object = {}) =>
    post(owner, "sales-documents", {
      branchId: main.id,
      type: "factura",
      customerId: business.id,
      lines: [{ productId: nail.id, quantity: "5", unitPrice: "10" }],
      payment: { condition: "cash", payments: [{ method: "cash" }] },
      ...more,
    });
  const stockOf = async (id: string) => (await (await owner.get(`/api/v1/stock/${id}`)).json()).quantity;
  const guides = async (query = "") => (await (await owner.get(`${PATH}?${query}`)).json()) as { total: number };
  return { ...tenant, main, north, unit, nail, bolt, add, business, person, guide, sell, stockOf, guides };
}

test.describe("issue", () => {
  test("a sale's guide with copies of everything it prints, and the stock goes out", async ({ newClient }) => {
    const { owner, main, nail, business, guide, stockOf } = await setUp(newClient);
    const lines = [
      { productId: nail.id, quantity: "2" },
      { description: "Caja  de muestras", unit: "BX", quantity: "1" },
    ];
    const { guide: saved, shortages } = await issued(owner, guide({ lines, note: "Tocar el timbre" }));
    expect(saved).toEqual({
      id: expect.any(String),
      branchId: main.id,
      series: "T001",
      number: 1,
      status: "pending",
      issuedAt: expect.any(String),
      issueDate: inDays(0),
      issuer: { ruc: COMPANY.ruc, name: COMPANY.legalName, ...PLACE, establishmentCode: "0000" },
      recipient: { id: business.id, docType: "ruc", docNumber: "20999999027", name: "Constructora Prueba S.A." },
      reason: { kind: "sale", description: null },
      salesDocument: null,
      transfer: null,
      transportDate: inDays(0),
      transport: { kind: "private", plate: "ABC123", driver: DRIVER },
      grossWeight: { value: "12.500", unit: "KGM" },
      packages: 3,
      origin: PLACE,
      destination: { address: "Jr. Obra 5", ubigeo: "150102", establishmentCode: null },
      note: "Tocar el timbre",
      movesStock: true,
      lines: [
        {
          position: 1,
          productId: nail.id,
          code: "CLA-2",
          sunatCode: null,
          description: "Clavo 2 pulgadas",
          unitName: expect.any(String),
          unitSunatCode: "NIU",
          quantity: "2.0000",
          toInvoice: "2.0000",
        },
        expect.objectContaining({ position: 2, productId: null, description: "Caja de muestras", unitSunatCode: "BX" }),
      ],
    });
    expect(shortages).toMatchObject([{ productId: nail.id, balance: "-2.0000" }]);
    expect(await stockOf(nail.id)).toBe("-2.0000");
    // SUNAT may have it already.
    const { status: _, ...copies } = saved;
    expect((await (await owner.get(`${PATH}/${saved.id}`)).json()).guide).toMatchObject(copies);
    const { movements } = await (await owner.get(`/api/v1/stock/movements?productId=${nail.id}`)).json();
    expect(movements).toMatchObject([
      {
        quantity: "-2.0000",
        reason: "sale",
        source: {
          type: "despatch_guide",
          id: saved.id,
          document: { type: "despatch_guide", series: "T001", number: "1" },
        },
      },
    ]);
    const { entries } = await (await owner.get("/api/v1/audit-log?entity=despatch_guide")).json();
    // What SUNAT answers is saved after it.
    expect(entries.at(-1)).toMatchObject({ action: "despatch_guide.created", entityId: saved.id });
    // Its recipient cannot be deleted any more.
    expect((await owner.delete(`/api/v1/parties/${business.id}`)).status()).toBe(409);
  });

  test("the guides of a factura move no stock, and together never take more than it has", async ({ newClient }) => {
    const { owner, nail, bolt, guide, sell, stockOf, guides } = await setUp(newClient);
    const factura = await sell();
    expect(await stockOf(nail.id)).toBe("-5.0000");
    const of = (quantity: string, productId = nail.id) =>
      guide({ salesDocumentId: factura.id, lines: [{ productId, quantity }] });
    const first = await issued(owner, of("3"));
    expect(first).toMatchObject({
      shortages: [],
      guide: { movesStock: false, salesDocument: { id: factura.id, type: "factura", series: "F001", number: 1 } },
    });
    expect(await errorOf(await issue(owner, of("2.5")))).toEqual([
      409,
      'Del comprobante F001-1 quedan 2 de "Clavo 2 pulgadas" por enviar.',
    ]);
    expect(await errorOf(await issue(owner, of("1", bolt.id)))).toEqual([
      409,
      '"Perno" no está en el comprobante F001-1.',
    ]);
    // Two at once for what is left: only one gets it.
    const both = await Promise.all([issue(owner, of("2")), issue(owner, of("2"))]);
    expect(both.map((response) => response.status()).sort()).toEqual([201, 409]);
    expect(await stockOf(nail.id)).toBe("-5.0000");
    expect(await guides(`salesDocumentId=${factura.id}`)).toMatchObject({ total: 2 });
  });

  test("what is left to send of a factura, without its guides and credit notes", async ({ newClient }) => {
    const { owner, tenantId, nail, bolt, guide, sell } = await setUp(newClient);
    const nails = (quantity: string) => ({ productId: nail.id, quantity, unitPrice: "10" });
    const factura = await sell({
      lines: [
        nails("5"),
        { productId: bolt.id, quantity: "1", unitPrice: "2" },
        nails("2"),
        { description: "Corte", unit: "ZZ", quantity: "1", unitPrice: "20" },
        { description: "Arena a granel", quantity: "1", unitPrice: "20" },
      ],
    });
    const read = (client = owner, id = factura.id) => client.get(`/api/v1/sales-documents/${id}/to-send`);
    const left = async () =>
      (await (await read()).json()).lines.map((line: Record<string, string>) => [line.productId, line.quantity]);
    // Both lines of nails together, and no services.
    expect(await (await read()).json()).toEqual({
      lines: [
        {
          productId: nail.id,
          code: "CLA-2",
          description: "Clavo 2 pulgadas",
          unitName: expect.any(String),
          quantity: "7.0000",
          certain: "7.0000",
        },
        expect.objectContaining({ productId: bolt.id, quantity: "1.0000" }),
      ],
      otherGoods: ["Arena a granel"],
    });
    const lines = [
      { productId: nail.id, quantity: "3" },
      { productId: bolt.id, quantity: "1" },
    ];
    await issued(owner, guide({ salesDocumentId: factura.id, lines }));
    expect(await left()).toEqual([[nail.id, "4.0000"]]);
    // One that SUNAT refused sent nothing.
    const refused = guide({ salesDocumentId: factura.id, note: "[sunat:rejected]" });
    await until(owner, (await issued(owner, refused)).guide.id, "rejected");
    expect(await left()).toEqual([[nail.id, "4.0000"]]);

    expect((await read(await newClient(tenantId, "warehouse"))).status()).toBe(200);
    expect((await read(await newClient(tenantId, "accountant"))).status()).toBe(403);
    expect(await errorOf(await read((await setUp(newClient)).owner))).toEqual([404, "Comprobante no encontrado."]);
    expect((await read(owner, UNKNOWN)).status()).toBe(404);
  });

  test("what was sent and what was credited, when nobody knows if it is the same", async ({ newClient }) => {
    const { owner, nail, guide, sell } = await setUp(newClient);
    const { id } = await sell();
    const status = async (of: string) =>
      (await (await owner.get(`/api/v1/sales-documents/${of}`)).json()).document.status;
    await expect.poll(() => status(id), { timeout: 20_000 }).toBe("accepted");
    const toSend = async () => (await owner.get(`/api/v1/sales-documents/${id}/to-send`)).json();
    await post(owner, `sales-documents/${id}/credit-notes`, {
      ...{ reasonCode: "07", reason: "Devolvió una parte", returnsGoods: true },
      lines: [{ position: 1, quantity: "2" }],
    });
    // Nothing was sent, so what came back never travelled.
    expect(await toSend()).toMatchObject({ lines: [{ quantity: "3.0000", certain: "3.0000" }] });
    await issued(owner, guide({ salesDocumentId: id, lines: [{ productId: nail.id, quantity: "3" }] }));
    expect(await toSend()).toMatchObject({ lines: [{ quantity: "2.0000", certain: "0.0000" }] });
  });

  test("none of a sale that is being voided", async ({ newClient }) => {
    const { owner, guide, sell } = await setUp(newClient);
    const { id } = await sell();
    const read = async () => (await (await owner.get(`/api/v1/sales-documents/${id}`)).json()).document;
    await expect.poll(async () => (await read()).status, { timeout: 20_000 }).toBe("accepted");
    const asked = await send(owner, `/api/v1/sales-documents/${id}/void`, {
      ...{ reason: "No se entregó", notDelivered: true, goodsLeft: false },
    });
    expect(asked.status(), await asked.text()).toBe(201);
    // In progress or already voided: neither may have one.
    expect((await owner.get(`/api/v1/sales-documents/${id}/to-send`)).status()).toBe(409);
    expect((await issue(owner, guide({ salesDocumentId: id }))).status()).toBe(409);
  });

  test("for another reason, whoever issues it says if the stock goes out", async ({ newClient }) => {
    const { owner, nail, person, guide, stockOf } = await setUp(newClient);
    const other = (movesStock: boolean) =>
      guide({ recipientId: person.id, reason: { kind: "other", description: "Muestras", movesStock } });
    expect((await issued(owner, other(false))).guide).toMatchObject({
      movesStock: false,
      reason: { kind: "other", description: "Muestras" },
    });
    expect(await stockOf(nail.id)).toBe("0.0000");
    expect((await issued(owner, other(true))).guide).toMatchObject({ movesStock: true, number: 2 });
    expect(await stockOf(nail.id)).toBe("-2.0000");
  });

  test("what a register sold already left the stock", async ({ newClient }) => {
    const { owner, nail, guide, stockOf } = await setUp(newClient);
    const saved = await issued(owner, guide({ reason: { kind: "sale", movesStock: false } }));
    expect(saved).toMatchObject({ shortages: [], guide: { reason: { kind: "sale" }, movesStock: false } });
    expect(await stockOf(nail.id)).toBe("0.0000");
  });

  test("each way of travelling, from the address of each branch", async ({ newClient }) => {
    const { owner, north, guide } = await setUp(newClient);
    // The main branch is at the address of the company.
    await owner.patch("/api/v1/company", { data: { ubigeo: null } });
    expect(await errorOf(await issue(owner, guide()))).toEqual([
      409,
      "Falta el ubigeo de tu empresa. Complétalo primero en sus datos.",
    ]);
    await owner.patch("/api/v1/company", { data: PLACE });
    const place = { address: "Jr. Norte 45", ubigeo: "150110" };
    expect(await errorOf(await issue(owner, guide({ branchId: north.id })))).toEqual([
      409,
      'Falta la dirección o el ubigeo de la sucursal "Norte". Complétalos primero.',
    ]);
    await owner.patch(`/api/v1/branches/${north.id}`, { data: place });
    const carrier = { ruc: CARRIER, name: "Transportes Prueba S.A.", mtcNumber: "15-1234 cnp" };
    const byCarrier = guide({
      branchId: north.id,
      transportDate: inDays(2),
      transport: { kind: "public", carrier },
      grossWeight: { value: "1.25", unit: "TNE" },
    });
    expect((await issued(owner, byCarrier)).guide).toMatchObject({
      series: "T002",
      number: 1,
      origin: place,
      transportDate: inDays(2),
      transport: { kind: "public", carrier: { ...carrier, mtcNumber: "151234CNP" } },
      grossWeight: { value: "1.250", unit: "TNE" },
    });
    expect((await issued(owner, guide({ transport: { kind: "private_light" } }))).guide.transport).toEqual({
      kind: "private_light",
    });
  });
});

test.describe("refuse", () => {
  test("invalid data", async ({ newClient }) => {
    const { owner, nail, guide, stockOf } = await setUp(newClient);
    const line = (more: object) => ({ lines: [{ productId: nail.id, quantity: "1", ...more }] });
    const drive = (more: object) => ({
      transport: { kind: "private", plate: "ABC123", driver: { ...DRIVER, ...more } },
    });
    const bad: [object, string][] = [
      [{ branchId: undefined }, "branchId"],
      [{ recipientId: undefined }, "recipientId"],
      [{ reason: { kind: "gift" } }, "reason.kind"],
      [{ reason: { kind: "other", movesStock: true } }, "reason.description"],
      [{ reason: { kind: "other", description: "ab", movesStock: true } }, "reason.description"],
      [{ reason: { kind: "other", description: "Muestras" } }, "reason.movesStock"],
      [
        { reason: { kind: "other", description: "Muestras", movesStock: false }, salesDocumentId: UNKNOWN },
        "salesDocumentId",
      ],
      [{ transportDate: "2027-02-30" }, "transportDate"],
      [{ transport: undefined }, "transport"],
      [{ transport: { kind: "private", plate: "AB-1", driver: DRIVER } }, "transport.plate"],
      [{ transport: { kind: "private", plate: "ABC123" } }, "transport.driver"],
      [drive({ idNumber: "1234" }), "transport.driver.idNumber"],
      [drive({ licence: "123" }), "transport.driver.licence"],
      [drive({ lastNames: " " }), "transport.driver.lastNames"],
      [{ transport: { kind: "public", carrier: { ruc: "123", name: "X" } } }, "transport.carrier.ruc"],
      [{ grossWeight: undefined }, "grossWeight"],
      [{ grossWeight: { value: "0" } }, "grossWeight.value"],
      [{ grossWeight: { value: "1.2345" } }, "grossWeight.value"],
      [{ grossWeight: { value: "1", unit: "LBR" } }, "grossWeight.unit"],
      [{ packages: undefined }, "packages"],
      [{ packages: 0 }, "packages"],
      [{ destination: { address: "Jr. Obra 5", ubigeo: "990101" } }, "destination.ubigeo"],
      [{ destination: { address: " ", ubigeo: "150101" } }, "destination.address"],
      [{ lines: [] }, "lines"],
      [line({ quantity: "0" }), "lines.0.quantity"],
      [line({ unit: "NIU" }), "lines.0.unit"],
      [line({ productId: undefined }), "lines.0.description"],
      [line({ productId: undefined, description: "Corte", unit: "ZZ" }), "lines.0.unit"],
    ];
    for (const [change, field] of bad) {
      expect(await errorOf(await issue(owner, guide(change))), JSON.stringify(change)).toEqual([
        400,
        `Dato inválido en "${field}".`,
      ]);
    }
    expect((await issue(owner, guide({ number: 5 }))).status()).toBe(400);
    expect(await errorOf(await owner.post(PATH, { data: guide() }))).toEqual([
      400,
      "Falta la clave de operación (Idempotency-Key).",
    ]);
    expect(await stockOf(nail.id)).toBe("0.0000");
  });

  test("what SUNAT would refuse, before it has a number", async ({ newClient }) => {
    const { owner, nail, add, guide, stockOf, guides } = await setUp(newClient);
    const by = (ruc: string) => ({ transport: { kind: "public", carrier: { ruc, name: "Transportes" } } });
    // The one of the test companies has a wrong check digit.
    const ruc = "20999999990";
    expect((await owner.patch("/api/v1/company", { data: { ruc } })).status()).toBe(200);
    const itself = await add({ docType: "ruc", docNumber: ruc, name: "Mi empresa S.A." });
    const short = await add({ docType: "ce", docNumber: "ABCD1", name: "Li" });
    const refused: [object, string][] = [
      [{ transportDate: inDays(-1) }, "La fecha del traslado no puede ser anterior a hoy."],
      [by("20999999002"), "El RUC del transportista no existe. Revísalo."],
      [by(ruc), "El transportista no puede ser tu propia empresa. Elige transporte privado."],
      [{ recipientId: itself.id }, "El destinatario de una venta no puede ser tu propia empresa."],
      [
        { recipientId: short.id },
        "SUNAT no aceptaría los datos de este destinatario. Revisa su documento y su nombre.",
      ],
    ];
    for (const [change, error] of refused) {
      expect(await errorOf(await issue(owner, guide(change)))).toEqual([409, error]);
    }
    expect(await guides()).toMatchObject({ total: 0 });
    expect(await stockOf(nail.id)).toBe("0.0000");
    expect((await issued(owner, guide())).guide.number).toBe(1);
  });

  test("what does not exist, is not a customer, is a service or is not in stock", async ({ newClient }) => {
    const { owner, north, nail, add, guide } = await setUp(newClient);
    const { units } = await (await owner.get("/api/v1/units")).json();
    const own = units.find((row: { sunatCode: string }) => row.sunatCode === "ZZ");
    const unit = own ?? (await post(owner, "units", { name: "Servicio", sunatCode: "ZZ" }));
    const cut = await post(owner, "products", { name: "Corte", unitId: unit.id });
    const supplier = await add({
      docType: "ruc",
      docNumber: "20999999108",
      name: "Solo provee",
      ...{ isCustomer: false, isSupplier: true },
    });
    const line = (productId: string) => ({ lines: [{ productId, quantity: "1" }] });
    const refused: [object, number, string][] = [
      [{ branchId: UNKNOWN }, 404, "Sucursal no encontrada."],
      [{ recipientId: UNKNOWN }, 404, "Cliente no encontrado."],
      [{ salesDocumentId: UNKNOWN }, 404, "Comprobante no encontrado."],
      [line(UNKNOWN), 404, "Producto no encontrado."],
      [line(cut.id), 409, '"Corte" es un servicio: no va en una guía.'],
      [{ recipientId: supplier.id }, 409, '"Solo provee" no está registrado como cliente.'],
    ];
    for (const [change, status, error] of refused) {
      expect(await errorOf(await issue(owner, guide(change)))).toEqual([status, error]);
    }
    await owner.patch("/api/v1/company", { data: { allowNegativeStock: false } });
    expect(await errorOf(await issue(owner, guide()))).toEqual([
      409,
      'No hay stock suficiente de "Clavo 2 pulgadas" en "Almacén principal": hay 0 y necesitas 2.',
    ]);
    await owner.patch(`/api/v1/branches/${north.id}`, { data: { active: false } });
    expect(await errorOf(await issue(owner, guide({ branchId: north.id })))).toEqual([
      409,
      'La sucursal "Norte" está desactivada.',
    ]);
    await owner.patch(`/api/v1/products/${nail.id}`, { data: { active: false } });
    expect(await errorOf(await issue(owner, guide()))).toEqual([
      409,
      'El producto "Clavo 2 pulgadas" está desactivado.',
    ]);
  });

  test("a document of another branch or another customer", async ({ newClient }) => {
    const { owner, north, person, guide, sell } = await setUp(newClient);
    await owner.patch(`/api/v1/branches/${north.id}`, { data: PLACE });
    const factura = await sell();
    const of = (more: object) => guide({ salesDocumentId: factura.id, ...more });
    expect(await errorOf(await issue(owner, of({ branchId: north.id })))).toEqual([
      409,
      "El comprobante F001-1 es de otra sucursal.",
    ]);
    expect(await errorOf(await issue(owner, of({ recipientId: person.id })))).toEqual([
      409,
      "El destinatario debe ser el cliente del comprobante F001-1.",
    ]);
  });
});

test.describe("who", () => {
  test("sales and the warehouse, only in their branches", async ({ request, newClient, newBranchClient }) => {
    const { owner, tenantId, main, north, guide } = await setUp(newClient);
    expect((await issue(request, guide())).status()).toBe(401);
    expect((await request.get(PATH)).status()).toBe(401);
    const { guide: saved } = await issued(await newClient(tenantId, "warehouse"), guide());
    const seller = await newClient(tenantId, "sales");
    await issued(seller, guide());
    const gift = (movesStock: boolean) => guide({ reason: { kind: "other", description: "Muestras", movesStock } });
    expect(await errorOf(await issue(seller, gift(true)))).toEqual([
      403,
      "Solo el almacén puede sacar productos sin una venta.",
    ]);
    await issued(seller, gift(false));
    const accountant = await newClient(tenantId, "accountant");
    expect(await errorOf(await issue(accountant, guide()))).toEqual([403, "No tienes permiso para hacer esto."]);
    expect((await accountant.get(`${PATH}/${saved.id}`)).status()).toBe(200);

    const elsewhere = await newBranchClient(tenantId, [north.id], "warehouse");
    expect(await errorOf(await issue(elsewhere, guide()))).toEqual([403, "No tienes acceso a esta sucursal."]);
    expect(await errorOf(await elsewhere.get(`${PATH}/${saved.id}`))).toEqual([404, "Guía no encontrada."]);
    expect(await (await elsewhere.get(PATH)).json()).toMatchObject({ total: 0, guides: [] });
    expect((await elsewhere.get(`${PATH}?branchId=${main.id}`)).status()).toBe(403);
    expect(await (await owner.get(PATH)).json()).toMatchObject({ total: 3 });
  });

  test("never with the data of another business", async ({ newClient }) => {
    const [mine, other] = [await setUp(newClient), await setUp(newClient)];
    const factura = await other.sell();
    for (const change of [
      { branchId: other.main.id },
      { recipientId: other.business.id },
      { lines: other.guide().lines },
      { salesDocumentId: factura.id },
    ]) {
      expect((await issue(mine.owner, mine.guide(change))).status()).toBe(404);
    }
    const { guide } = await issued(other.owner, other.guide());
    expect((await mine.owner.get(`${PATH}/${guide.id}`)).status()).toBe(404);
    expect(await mine.guides()).toMatchObject({ total: 0 });
  });
});

test("the same request sent again gives the same guide", async ({ newClient }) => {
  const { owner, nail, guide, stockOf, guides } = await setUp(newClient);
  const key = randomUUID();
  const responses = await Promise.all([1, 2, 3, 4].map(() => issue(owner, guide(), key)));
  const bodies = await Promise.all(responses.map((response) => response.json()));
  for (const [index, response] of responses.entries()) {
    expect(response.status()).toBe(201);
    expect(bodies[index]).toEqual(bodies[0]);
  }
  expect((await issue(owner, guide({ packages: 9 }), key)).status()).toBe(422);
  expect(await guides()).toMatchObject({ total: 1 });
  expect(await stockOf(nail.id)).toBe("-2.0000");
});

test("the list filters", async ({ request, newClient, newBranchClient }) => {
  const { tenantId, owner, main, north, person, business, guide, guides } = await setUp(newClient);
  for (const more of [{}, { recipientId: person.id }]) {
    await until(owner, (await issued(owner, guide(more))).guide.id, "accepted");
  }
  const totals: [string, number][] = [
    [`branchId=${main.id}`, 2],
    [`branchId=${north.id}`, 0],
    [`recipientId=${business.id}`, 1],
    ["status=pending", 0],
    ["status=accepted", 2],
    ["number=t001-2", 1],
    ["number=T001", 2],
    [`from=${inDays(0)}&to=${inDays(0)}`, 2],
    [`from=${inDays(1)}`, 0],
    [`to=${inDays(-1)}`, 0],
  ];
  for (const [query, total] of totals) expect((await guides(query)).total, query).toBe(total);
  expect(await guides("pageSize=1&page=2")).toMatchObject({ total: 2, guides: [{ number: 1 }] });
  for (const query of ["status=x", "number=F001-1", `from=${inDays(1)}&to=${inDays(0)}`, "recipientId=1"]) {
    expect((await owner.get(`${PATH}?${query}`)).status(), query).toBe(400);
  }
  const search = async (data: object, client = owner) => client.post(`${PATH}/search`, { data });
  const found: [object, number][] = [
    [{}, 2],
    [{ q: "constructora" }, 1],
    [{ q: "prueba ROSA" }, 1],
    [{ q: "12345678" }, 1],
    [{ q: "t001-02" }, 1],
    [{ q: "T001" }, 2],
    [{ q: "2" }, 1],
    [{ q: "nadie" }, 0],
    [{ q: "F001-2" }, 0],
    [{ q: "%" }, 0],
    [{ q: "rosa", status: "rejected" }, 0],
  ];
  for (const [data, total] of found) {
    expect((await (await search(data)).json()).total, JSON.stringify(data)).toBe(total);
  }
  for (const data of [{ q: "" }, { status: "x" }, { from: inDays(1), to: inDays(0) }]) {
    expect((await search(data)).status(), JSON.stringify(data)).toBe(400);
  }
  expect((await search({}, request)).status()).toBe(401);
  const elsewhere = await newBranchClient(tenantId, [north.id], "warehouse");
  expect((await (await search({ q: "rosa" }, elsewhere)).json()).total).toBe(0);
  expect((await (await search({}, await newClient(newTenantId(), "owner"))).json()).total).toBe(0);
  expect((await owner.get(`${PATH}/x`)).status()).toBe(400);
  expect((await owner.get(`${PATH}/${UNKNOWN}`)).status()).toBe(404);
});

test.describe("invoice", () => {
  const CASH = { condition: "cash", payments: [{ method: "cash" }] };

  async function setUpGuide(newClient: NewClient) {
    const tenant = await setUp(newClient);
    const { owner, main, business, nail, guide } = tenant;
    const accepted = async (more: object = {}) => {
      const lines = [{ productId: nail.id, quantity: "5" }];
      const { guide: saved } = await issued(owner, guide({ lines, ...more }));
      await until(owner, saved.id, "accepted");
      return saved as { id: string };
    };
    const line = (id: string, quantity: string, more: object = {}) => ({
      guide: { id, position: 1 },
      quantity,
      unitPrice: "10",
      ...more,
    });
    const invoice = (lines: object[], more: object = {}, key?: string) =>
      send(
        owner,
        "/api/v1/sales-documents",
        { branchId: main.id, type: "factura", customerId: business.id, lines, payment: CASH, ...more },
        key,
      );
    const toInvoice = async (id: string) =>
      (await (await owner.get(`${PATH}/${id}`)).json()).guide.lines.map((row: { toInvoice: string }) => row.toInvoice);
    return { ...tenant, accepted, line, invoice, toInvoice };
  }

  test("in parts, and the stock goes out once", async ({ newClient }) => {
    const { owner, nail, accepted, line, invoice, toInvoice, stockOf, guide } = await setUpGuide(newClient);
    const saved = await accepted();
    expect(await stockOf(nail.id)).toBe("-5.0000");

    const key = randomUUID();
    const first = await invoice([line(saved.id, "2")], {}, key);
    expect(first.status(), await first.text()).toBe(201);
    const { document, shortages } = await first.json();
    expect(document).toMatchObject({
      total: "20.00",
      guides: [{ id: saved.id, series: "T001", number: 1 }],
      lines: [{ productId: nail.id, code: "CLA-2", description: "Clavo 2 pulgadas", quantity: "2.0000" }],
    });
    expect(shortages).toEqual([]);
    expect((await (await invoice([line(saved.id, "2")], {}, key)).json()).document.id).toBe(document.id);
    expect((await (await owner.get(`/api/v1/sales-documents/${document.id}`)).json()).document).toMatchObject({
      guides: [{ id: saved.id }],
    });
    expect(await toInvoice(saved.id)).toEqual(["3.0000"]);

    expect(await errorOf(await invoice([line(saved.id, "3.5")]))).toEqual([
      409,
      'De la guía T001-1 quedan 3 de "Clavo 2 pulgadas" por facturar.',
    ]);
    // The same line twice counts both.
    expect((await invoice([line(saved.id, "2"), line(saved.id, "2")])).status()).toBe(409);
    // Two at once for what is left: only one gets it.
    const both = await Promise.all([invoice([line(saved.id, "3")]), invoice([line(saved.id, "3")])]);
    expect(both.map((response) => response.status()).sort()).toEqual([201, 409]);
    expect(await toInvoice(saved.id)).toEqual(["0.0000"]);
    expect(await stockOf(nail.id)).toBe("-5.0000");

    // Its goods travelled already, so another guide of the factura has nothing to take.
    const again = guide({ salesDocumentId: document.id, lines: [{ productId: nail.id, quantity: "1" }] });
    expect(await errorOf(await issue(owner, again))).toEqual([
      409,
      'Del comprobante F001-1 quedan 0 de "Clavo 2 pulgadas" por enviar.',
    ]);
  });

  test("several guides with other products, which do leave the stock now", async ({ newClient }) => {
    const { bolt, nail, accepted, line, invoice, stockOf } = await setUpGuide(newClient);
    const [one, two] = [await accepted(), await accepted()];
    const lines = [
      line(two.id, "5"),
      line(one.id, "5", { description: "Clavo de dos pulgadas" }),
      { productId: bolt.id, quantity: "3", unitPrice: "1" },
      { description: "Flete", unit: "ZZ", quantity: "1", unitPrice: "30" },
    ];
    const response = await invoice(lines);
    expect(response.status(), await response.text()).toBe(201);
    const { document, shortages } = await response.json();
    expect(document.guides).toMatchObject([{ number: 1 }, { number: 2 }]);
    expect(document.lines[1].description).toBe("Clavo de dos pulgadas");
    expect(shortages).toMatchObject([{ productId: bolt.id, balance: "-3.0000" }]);
    expect([await stockOf(nail.id), await stockOf(bolt.id)]).toEqual(["-10.0000", "-3.0000"]);
  });

  test("what travelled with the guide comes back too, next to what the factura took", async ({ newClient }) => {
    const { owner, bolt, nail, accepted, line, invoice, stockOf } = await setUpGuide(newClient);
    const saved = await accepted();
    const response = await invoice([line(saved.id, "5"), { productId: bolt.id, quantity: "3", unitPrice: "1" }]);
    expect(response.status(), await response.text()).toBe(201);
    const read = async (id: string) => (await (await owner.get(`/api/v1/sales-documents/${id}`)).json()).document;
    const { id } = (await response.json()).document;
    await expect.poll(async () => (await read(id)).status, { timeout: 20_000 }).toBe("accepted");
    const { lines: creditable } = await (await owner.get(`/api/v1/sales-documents/${id}/creditable`)).json();
    const warehouseId = expect.stringMatching(/^[0-9a-f-]{36}$/);
    expect(creditable.map((row: { stock: object | null }) => row.stock)).toEqual([
      { warehouseId, quantity: "-5.0000" },
      { warehouseId, quantity: "-3.0000" },
    ]);
    const note = await post(owner, `sales-documents/${id}/credit-notes`, {
      ...{ reasonCode: "07", reason: "Devolvió una parte", returnsGoods: true },
      lines: [
        { position: 1, quantity: "2" },
        { position: 2, quantity: "1" },
      ],
    });
    await expect.poll(async () => (await read(note.id)).status, { timeout: 20_000 }).toBe("accepted");
    expect([await stockOf(nail.id), await stockOf(bolt.id)]).toEqual(["-3.0000", "-2.0000"]);
    // The nails already travelled, and one of the bolts came back.
    const { lines } = await (await owner.get(`/api/v1/sales-documents/${id}/to-send`)).json();
    expect(lines).toMatchObject([{ productId: bolt.id, quantity: "2.0000" }]);
  });

  test("refuse what is not a guide to invoice", async ({ newClient }) => {
    const { main, north, person, nail, accepted, line, invoice, guide, owner, sell, stockOf } =
      await setUpGuide(newClient);
    const saved = await accepted();
    const refused = async (lines: object[], more?: object) => errorOf(await invoice(lines, more));
    for (const more of [{ productId: nail.id }, { unit: "NIU" }, { quantity: "0" }, { guide: { id: saved.id } }]) {
      expect((await refused([line(saved.id, "1", more)]))[0], JSON.stringify(more)).toBe(400);
    }
    expect(await refused([line(UNKNOWN, "1")])).toEqual([404, "Guía no encontrada en esta sucursal."]);
    expect(await refused([line(saved.id, "1")], { branchId: north.id })).toEqual([
      404,
      "Guía no encontrada en esta sucursal.",
    ]);
    expect(await refused([line(saved.id, "1", { guide: { id: saved.id, position: 2 } })])).toEqual([
      404,
      "La guía T001-1 no tiene la línea 2.",
    ]);
    expect(await refused([line(saved.id, "1")], { type: "boleta", customerId: person.id })).toEqual([
      409,
      "El cliente debe ser el destinatario de la guía T001-1.",
    ]);

    const { guide: waiting } = await issued(owner, guide());
    expect(await refused([line(waiting.id, "1")])).toEqual([
      409,
      "SUNAT todavía no aceptó la guía T001-2: no se puede facturar.",
    ]);
    const other = await accepted({ reason: { kind: "other", description: "Muestras", movesStock: false } });
    expect(await refused([line(other.id, "1")])).toEqual([
      409,
      "La guía T001-3 no es de una venta: no se puede facturar.",
    ]);
    const factura = await sell({ branchId: main.id });
    const sold = "Los productos de la guía T001-4 ya se vendieron con otro comprobante.";
    expect(await refused([line((await accepted({ salesDocumentId: factura.id })).id, "1")])).toEqual([409, sold]);
    const register = await accepted({ reason: { kind: "sale", movesStock: false } });
    expect(await refused([line(register.id, "1")])).toEqual([409, sold.replace("T001-4", "T001-5")]);
    // 5 and 2 with their guides, and 5 with the factura.
    expect(await stockOf(nail.id)).toBe("-12.0000");
  });

  test("only who sells, and only in their branch", async ({ newClient, newBranchClient }) => {
    const { tenantId, main, north, business, accepted, line } = await setUpGuide(newClient);
    const saved = await accepted();
    const data = {
      branchId: main.id,
      type: "factura",
      customerId: business.id,
      lines: [line(saved.id, "1")],
      payment: CASH,
    };
    const warehouse = await newClient(tenantId, "warehouse");
    expect((await send(warehouse, "/api/v1/sales-documents", data)).status()).toBe(403);
    const elsewhere = await newBranchClient(tenantId, [north.id], "sales");
    expect(await errorOf(await send(elsewhere, "/api/v1/sales-documents", { ...data, branchId: north.id }))).toEqual([
      404,
      "Guía no encontrada en esta sucursal.",
    ]);
    // Of another company.
    const stranger = await setUp(newClient);
    const theirs = { ...data, branchId: stranger.main.id, customerId: stranger.business.id };
    expect((await send(stranger.owner, "/api/v1/sales-documents", theirs)).status()).toBe(404);
  });
});

test.describe("sending", () => {
  const sendingOf = async (client: APIRequestContext, id: string) =>
    (await (await client.get(`${PATH}/${id}/sending`)).json()).sending;
  const says = (scenario: string) => ({ note: `Frágil [sunat:${scenario}]` });

  test("SUNAT accepts it, and its files can be downloaded", async ({ newClient }) => {
    const { owner, tenantId, guide } = await setUp(newClient);
    const { id } = (await issued(owner, guide())).guide;
    await until(owner, id, "accepted");
    // Whoever hands over the goods has to know.
    const warehouse = await newClient(tenantId, "warehouse");
    expect(await sendingOf(warehouse, id)).toMatchObject({
      status: "accepted",
      nextTryAt: null,
      lastDay: inDays(1),
      paused: false,
      hash: expect.any(String),
      files: { xml: true, cdr: true },
      qr: `https://e-factura.sunat.gob.pe/v1/contribuyente/gre/comprobantes/descargaqr?hashqr=SIMULADO-${COMPANY.ruc}-09-T001-1`,
      attempts: [
        { kind: "send", outcome: "processing" },
        { kind: "lookup", outcome: "accepted", hasReceipt: true },
      ],
    });
    const xml = await owner.get(`${PATH}/${id}/sending/xml`);
    expect(xml.headers()["content-disposition"]).toBe(`attachment; filename="${COMPANY.ruc}-09-T001-1.xml"`);
    expect(await xml.text()).toContain("<DespatchAdvice");
    const cdr = await owner.get(`${PATH}/${id}/sending/cdr`);
    expect((await cdr.body()).subarray(0, 2).toString()).toBe("PK");
    expect(await errorOf(await owner.post(`${PATH}/${id}/sending/retry`))).toEqual([
      409,
      "Esta guía no se puede enviar otra vez.",
    ]);
  });

  for (const [scenario, status] of [
    ["rejected", "rejected"],
    ["invalid", "needs_fix"],
    ["conflict", "conflict"],
  ] as const) {
    test(`${scenario} ends as ${status}, and the stock stays out`, async ({ newClient }) => {
      const { owner, nail, guide, stockOf } = await setUp(newClient);
      const { id } = (await issued(owner, guide(says(scenario)))).guide;
      await until(owner, id, status);
      expect(await stockOf(nail.id)).toBe("-2.0000");
      expect((await sendingOf(owner, id)).qr).toBeNull();
      const retry = await owner.post(`${PATH}/${id}/sending/retry`);
      expect(retry.status()).toBe(status === "needs_fix" ? 202 : 409);
    });
  }

  test("there is no QR while SUNAT processes it", async ({ newClient }) => {
    const { owner, guide } = await setUp(newClient);
    const { id } = (await issued(owner, guide(says("processing")))).guide;
    await until(owner, id, "processing");
    expect(await sendingOf(owner, id)).toMatchObject({ status: "processing", qr: null });
  });

  test("one that SUNAT rejected needs attention, in its branch", async ({ newClient, newBranchClient }) => {
    const { owner, tenantId, main, north, guide } = await setUp(newClient);
    const guidesOf = async (client: APIRequestContext, query = "") =>
      (await (await client.get(`/api/v1/sunat-attention${query}`)).json()).guides;
    const good = (await issued(owner, guide())).guide.id;
    const { id } = (await issued(owner, guide(says("rejected")))).guide;
    await until(owner, good, "accepted");
    await until(owner, id, "rejected");
    const rejected = {
      id,
      branchId: main.id,
      series: "T001",
      number: 2,
      recipientName: "Constructora Prueba S.A.",
      issueDate: inDays(0),
      lastDay: inDays(1),
      movesStock: true,
      status: "rejected",
      issues: [{ code: expect.any(String), message: expect.any(String) }],
    };
    expect(await guidesOf(owner)).toEqual({ sending: "on", total: 1, first: [rejected] });
    expect(await guidesOf(await newBranchClient(tenantId, [main.id], "warehouse"))).toMatchObject({ total: 1 });
    const none = { sending: "on", total: 0, first: [] };
    expect(await guidesOf(owner, `?branchId=${north.id}`)).toEqual(none);
    expect(await guidesOf(await newBranchClient(tenantId, [north.id], "warehouse"))).toEqual(none);
    expect(await guidesOf((await setUp(newClient)).owner)).toEqual(none);
  });

  test("a blocked login stops the guides and not the facturas, until the owner resumes them", async ({ newClient }) => {
    const { owner, tenantId, guide, sell } = await setUp(newClient);
    const get = async () => (await (await owner.get("/api/v1/sunat-sending")).json()).sending;
    const resume = (client: APIRequestContext) => client.post("/api/v1/sunat-sending/guides/resume");
    expect(await errorOf(await resume(owner))).toEqual([409, "El envío a SUNAT no está en pausa."]);
    const { id } = (await issued(owner, guide(says("account_blocked")))).guide;
    await expect.poll(async () => (await get()).guides.pause, { timeout: 20_000 }).not.toBeNull();
    const waiting = (await issued(owner, guide())).guide.id;
    expect(await sendingOf(owner, waiting)).toMatchObject({ status: "pending", paused: true, attempts: [] });
    expect((await owner.post(`${PATH}/${waiting}/sending/retry`)).status()).toBe(409);
    // Whoever is not the owner is told too, and that the documents still leave.
    const seller = await newClient(tenantId, "sales");
    expect(await (await seller.get("/api/v1/sunat-attention")).json()).toMatchObject({
      sending: "on",
      guides: { sending: "paused" },
    });

    const document = await sell();
    const statusOf = async () =>
      (await (await owner.get(`/api/v1/sales-documents/${document.id}`)).json()).document.status;
    await expect.poll(statusOf, { timeout: 20_000 }).toBe("accepted");
    expect((await get()).pause).toBeNull();

    expect((await resume(seller)).status()).toBe(403);
    expect((await resume(owner)).status()).toBe(200);
    await expect.poll(async () => (await sendingOf(owner, id)).attempts.length, { timeout: 20_000 }).toBeGreaterThan(1);
  });

  test("access: session, role, branch and tenant", async ({ newClient, newBranchClient, request }) => {
    const { owner, tenantId, north, guide } = await setUp(newClient);
    const { id } = (await issued(owner, guide())).guide;
    const elsewhere = await newBranchClient(tenantId, [north.id], "warehouse");
    const stranger = (await setUp(newClient)).owner;
    for (const path of ["sending", "sending/xml", "sending/cdr"]) {
      expect((await request.get(`${PATH}/${id}/${path}`)).status()).toBe(401);
      expect((await elsewhere.get(`${PATH}/${id}/${path}`)).status()).toBe(404);
      expect((await stranger.get(`${PATH}/${id}/${path}`)).status()).toBe(404);
    }
    const accountant = await newClient(tenantId, "accountant");
    expect((await accountant.get(`${PATH}/${id}/sending`)).status()).toBe(200);
    expect((await accountant.post(`${PATH}/${id}/sending/retry`)).status()).toBe(403);
    expect((await stranger.post(`${PATH}/${id}/sending/retry`)).status()).toBe(404);
  });
});

test.describe("close by hand", () => {
  const close = (client: APIRequestContext, id: string, data: object = {}) =>
    client.post(`${PATH}/${id}/close`, {
      data: { as: "voided", reason: "El camión no llegó a salir", checkedInSunat: true, goods: "returned", ...data },
    });

  test("voided in SUNAT's portal: the goods come back and its number is not used again", async ({ newClient }) => {
    const { owner, nail, guide, stockOf } = await setUp(newClient);
    const { id } = (await issued(owner, guide())).guide;
    await until(owner, id, "accepted");
    const response = await close(owner, id);
    expect(response.status(), await response.text()).toBe(200);
    expect((await response.json()).guide).toMatchObject({ id, status: "voided", number: 1 });
    expect(await stockOf(nail.id)).toBe("0.0000");
    expect((await close(owner, id)).status()).toBe(409);
    expect((await issued(owner, guide())).guide.number).toBe(2);
    expect(await stockOf(nail.id)).toBe("-2.0000");
    const { entries } = await (await owner.get(`/api/v1/audit-log?entityId=${id}`)).json();
    expect(entries[0]).toMatchObject({
      action: "despatch_guide.voided",
      after: { reason: "El camión no llegó a salir" },
    });
  });

  test("not one that its factura already invoices, until that one is over", async ({ newClient }) => {
    const { owner, main, business, nail, guide, stockOf } = await setUp(newClient);
    const { id } = (await issued(owner, guide())).guide;
    await until(owner, id, "accepted");
    const factura = await post(owner, "sales-documents", {
      branchId: main.id,
      type: "factura",
      customerId: business.id,
      lines: [{ guide: { id, position: 1 }, quantity: "2", unitPrice: "10" }],
      payment: { condition: "cash", payments: [{ method: "cash" }] },
    });
    expect(await errorOf(await close(owner, id))).toEqual([
      409,
      "La guía ya está en el comprobante F001-1, así que no se puede anular.",
    ]);
    const path = `/api/v1/sales-documents/${factura.id}`;
    const statusOf = async () => (await (await owner.get(path)).json()).document.status;
    await expect.poll(statusOf, { timeout: 20_000 }).toBe("accepted");
    await post(owner, `sales-documents/${factura.id}/void`, {
      reason: "Se cobró dos veces",
      notDelivered: true,
      goodsLeft: false,
    });
    const voidOf = async () => (await (await owner.get(path)).json()).document.void.status;
    await expect.poll(voidOf, { timeout: 20_000 }).toBe("processing");
    // SUNAT is asked for its answer a minute later: this does not wait for it.
    expect((await owner.post(`${path}/void/sending/retry`)).status()).toBe(202);
    await expect.poll(statusOf, { timeout: 20_000 }).toBe("voided");
    expect(await stockOf(nail.id)).toBe("-2.0000");
    expect((await close(owner, id)).status()).toBe(200);
    expect(await stockOf(nail.id)).toBe("0.0000");
  });

  test("only the owner, and only of their business", async ({ newClient, request }) => {
    const { owner, tenantId, guide } = await setUp(newClient);
    const { id } = (await issued(owner, guide())).guide;
    expect((await close(request, id)).status()).toBe(401);
    for (const role of ["sales", "warehouse", "accountant"] as const) {
      expect((await close(await newClient(tenantId, role), id)).status()).toBe(403);
    }
    expect((await close((await setUp(newClient)).owner, id)).status()).toBe(404);
    expect((await close(owner, UNKNOWN)).status()).toBe(404);
    for (const bad of [{ as: "x" }, { reason: "" }, { goods: "x" }, { other: 1 }]) {
      expect((await close(owner, id, bad)).status()).toBe(400);
    }
  });
});
