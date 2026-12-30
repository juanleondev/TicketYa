import { randomUUID } from "node:crypto";
import { toLimaDateString } from "@ticketya/shared";
import { type APIRequestContext, COMPANY, createTwoBranches, errorOf, expect, newTenantId, test } from "./helpers";

const PATH = "/api/v1/sales-documents";
const UNKNOWN = "01900000-0000-7000-8000-00000000ffff";
type NewClient = Parameters<typeof createTwoBranches>[0];

const issue = (client: APIRequestContext, data: object, key: string = randomUUID()) =>
  client.post(PATH, { data, headers: { "Idempotency-Key": key } });

async function post(client: APIRequestContext, path: string, data: object) {
  const response = await client.post(`/api/v1/${path}`, { data, headers: { "Idempotency-Key": randomUUID() } });
  expect(response.status(), await response.text()).toBe(201);
  return Object.values(await response.json())[0] as { id: string } & Record<string, unknown>;
}

async function issued(client: APIRequestContext, data: object) {
  const response = await issue(client, data);
  expect(response.status(), await response.text()).toBe(201);
  return response.json();
}

/** Two branches, a product, a company and a person as customers. */
async function setUp(newClient: NewClient) {
  const tenant = await createTwoBranches(newClient);
  const { owner, main, north } = tenant;
  const { units } = await (await owner.get("/api/v1/units")).json();
  const unit = units.find((row: { sunatCode: string }) => row.sunatCode === "NIU");
  const nail = await post(owner, "products", { name: "Clavo 2 pulgadas", sku: "CLA-2", unitId: unit.id });
  const add = (data: object) => post(owner, "parties", { isCustomer: true, ...data });
  const business = await add({
    docType: "ruc",
    docNumber: "20999999027",
    name: "Constructora Prueba S.A.",
    address: "Av. Prueba 123",
  });
  const person = await add({ docType: "dni", docNumber: "12345678", name: "Rosa Prueba" });
  const sale = (more: object = {}) => ({
    branchId: main.id,
    type: "boleta",
    lines: [{ productId: nail.id, quantity: "2", unitPrice: "12.50" }],
    ...more,
  });
  const factura = (more: object = {}) => sale({ type: "factura", customerId: business.id, ...more });
  return { ...tenant, main, north, unit, nail, business, person, add, sale, factura };
}

const documentsOf = async (owner: APIRequestContext) =>
  (await (await owner.get("/api/v1/audit-log?entity=sales_document&pageSize=100")).json()).entries.filter(
    // What the sending does later is in sunat-sending.spec.ts.
    ({ action }: { action: string }) => action === "sales_document.created",
  );
/** Last number given by each series of a branch. */
async function lastNumber(owner: APIRequestContext, branchId: string, type: string) {
  const { series } = await (await owner.get(`/api/v1/document-series?branchId=${branchId}`)).json();
  return series.find((row: { type: string }) => row.type === type).lastNumber;
}

test.describe("issue", () => {
  test("a factura with copies of everything it prints", async ({ newClient }) => {
    const { owner, main, nail, business, factura } = await setUp(newClient);
    const warehouses = (await (await owner.get(`/api/v1/warehouses?branchId=${main.id}`)).json()).warehouses;
    const lines = [
      { productId: nail.id, quantity: "2", unitPrice: "12.50" },
      { productId: nail.id, description: "Clavo  galvanizado", quantity: "0.5", unitPrice: "10" },
      { description: "Servicio de corte", unit: "ZZ", quantity: "1", unitPrice: "88" },
    ];
    const { document, shortages, notice } = await issued(owner, factura({ lines }));
    expect(document).toEqual({
      id: expect.any(String),
      branchId: main.id,
      type: "factura",
      series: "F001",
      number: 1,
      status: "pending",
      issuedAt: expect.any(String),
      issueDate: toLimaDateString(document.issuedAt),
      soldAt: document.issuedAt,
      issuer: { ruc: COMPANY.ruc, name: COMPANY.legalName, address: null, ubigeo: null, establishmentCode: "0000" },
      customer: {
        id: business.id,
        docType: "ruc",
        docNumber: "20999999027",
        name: "Constructora Prueba S.A.",
        address: "Av. Prueba 123",
      },
      currency: "PEN",
      exchangeRate: null,
      igvPercentage: "18.00",
      taxed: "100.00",
      exempt: "0.00",
      unaffected: "0.00",
      igv: "18.00",
      total: "118.00",
      needsReview: true,
      lines: [
        {
          position: 1,
          productId: nail.id,
          code: "CLA-2",
          sunatCode: null,
          description: "Clavo 2 pulgadas",
          unitName: expect.any(String),
          unitSunatCode: "NIU",
          igvType: "taxed",
          quantity: "2.0000",
          unitPrice: "12.5000000",
          unitValue: "10.5932203",
          value: "21.19",
          igv: "3.81",
          total: "25.00",
        },
        expect.objectContaining({ position: 2, description: "Clavo galvanizado", total: "5.00" }),
        expect.objectContaining({
          position: 3,
          productId: null,
          code: null,
          description: "Servicio de corte",
          unitSunatCode: "ZZ",
          total: "88.00",
        }),
      ],
    });
    expect(shortages).toEqual([{ productId: nail.id, warehouseId: warehouses[0].id, balance: "-2.5000" }]);
    expect(notice).toBeNull();
    expect(await documentsOf(owner)).toMatchObject([{ action: "sales_document.created", entityId: document.id }]);

    // Later changes of the customer do not reach it, and it cannot be deleted any more.
    expect(await errorOf(await owner.delete(`/api/v1/parties/${business.id}`))).toEqual([
      409,
      "No puedes eliminarlo porque ya tiene operaciones registradas.",
    ]);
  });

  test("a boleta without a customer, up to S/ 700", async ({ newClient }) => {
    const { owner, person, sale } = await setUp(newClient);
    const lines = (unitPrice: string) => [{ description: "Servicio", quantity: "1", unitPrice }];
    expect((await issued(owner, sale({ lines: lines("700") }))).document).toMatchObject({
      series: "B001",
      number: 1,
      customer: null,
      total: "700.00",
    });
    expect(await errorOf(await issue(owner, sale({ lines: lines("700.01") })))).toEqual([
      409,
      "Una boleta de más de S/ 700 necesita los datos del cliente.",
    ]);
    const { document } = await issued(owner, sale({ customerId: person.id, lines: lines("700.01") }));
    expect(document).toMatchObject({ number: 2, customer: { docType: "dni", name: "Rosa Prueba" } });
  });

  test("products that are exempt or unaffected have no IGV", async ({ newClient }) => {
    const { owner, unit, nail, sale } = await setUp(newClient);
    const book = await post(owner, "products", { name: "Libro", unitId: unit.id, igvType: "exempt" });
    const sample = await post(owner, "products", { name: "Muestra", unitId: unit.id, igvType: "unaffected" });
    const lines = [nail, book, sample].map(({ id }) => ({ productId: id, quantity: "1", unitPrice: "11.80" }));
    expect((await issued(owner, sale({ lines }))).document).toMatchObject({
      taxed: "10.00",
      exempt: "11.80",
      unaffected: "11.80",
      igv: "1.80",
      total: "35.40",
      needsReview: false,
      lines: [{ igv: "1.80" }, { igv: "0.00", value: "11.80", unitValue: "11.8000000" }, { igvType: "unaffected" }],
    });
  });

  test("each branch uses its series, warehouse, address and establishment code", async ({ newClient }) => {
    const { owner, main, north, nail, sale } = await setUp(newClient);
    const place = { address: "Jr. Norte 45", ubigeo: "150101" };
    expect((await owner.patch(`/api/v1/branches/${north.id}`, { data: place })).status()).toBe(200);
    await owner.patch(`/api/v1/branches/${main.id}`, { data: { address: "Av. Antigua 9", ubigeo: "150103" } });
    await owner.patch("/api/v1/company", { data: { address: "Av. Fiscal 1", ubigeo: "150102" } });
    const first = await issued(owner, sale());
    const second = await issued(owner, sale({ branchId: north.id }));
    // The main branch is at the fiscal address, the one the company has now.
    expect(first.document).toMatchObject({
      series: "B001",
      number: 1,
      issuer: { address: "Av. Fiscal 1", ubigeo: "150102", establishmentCode: "0000" },
    });
    expect(second.document).toMatchObject({
      series: "B002",
      number: 1,
      issuer: { ...place, establishmentCode: "0001" },
    });
    expect(first.shortages).toMatchObject([{ productId: nail.id, balance: "-2.0000" }]);
    expect(second.shortages).toMatchObject([{ productId: nail.id, balance: "-2.0000" }]);
    expect(first.shortages[0].warehouseId).not.toBe(second.shortages[0].warehouseId);
    expect(await lastNumber(owner, main.id, "boleta")).toBe(1);
  });

  test("in dollars it keeps the rate of the day, and says when it is an older one", async ({ newClient }) => {
    const { owner, business, sale, factura } = await setUp(newClient);
    const usd = { currency: "USD" };
    const today = toLimaDateString(new Date());
    const [year, month, day] = today.split("-");
    expect(await errorOf(await issue(owner, factura(usd)))).toEqual([
      409,
      `Falta el tipo de cambio del ${day}/${month}/${year}. El dueño o el contador debe registrarlo.`,
    ]);
    const yesterday = toLimaDateString(Date.now() - 86_400_000);
    const save = (date: string, buy: string, sell: string) =>
      owner.put(`/api/v1/exchange-rates/${date}`, { data: { buy, sell } });
    expect((await save(yesterday, "3.7", "3.71")).ok()).toBe(true);
    const old = await issued(owner, factura(usd));
    expect(old.document).toMatchObject({ currency: "USD", exchangeRate: "3.710" });
    expect(old.notice).toContain("Se usa el último");
    expect((await save(today, "3.74", "3.752")).ok()).toBe(true);
    expect(await issued(owner, sale({ ...usd, customerId: business.id }))).toMatchObject({
      document: { exchangeRate: "3.752" },
      notice: null,
    });
    expect(await errorOf(await issue(owner, sale(usd)))).toEqual([
      409,
      "Una boleta en dólares necesita los datos del cliente.",
    ]);
  });
});

test("a service does not have stock", async ({ newClient }) => {
  const { owner, sale } = await setUp(newClient);
  const { units } = await (await owner.get("/api/v1/units")).json();
  const own = units.find((row: { sunatCode: string }) => row.sunatCode === "ZZ");
  const unit = own ?? (await post(owner, "units", { name: "Servicio", sunatCode: "ZZ" }));
  const cut = await post(owner, "products", { name: "Corte", unitId: unit.id });
  await owner.patch("/api/v1/company", { data: { allowNegativeStock: false } });
  const lines = [{ productId: cut.id, quantity: "1", unitPrice: "5" }];
  expect(await issued(owner, sale({ lines }))).toMatchObject({ shortages: [], document: { needsReview: false } });
  // Changing the unit would leave its products without stock control, or with it from one day to the next.
  const change = await owner.patch(`/api/v1/units/${unit.id}`, { data: { sunatCode: "NIU" } });
  expect(await errorOf(change)).toEqual([
    409,
    "La unidad ya tiene productos: no puede pasar de bienes a servicios ni al revés. Crea otra.",
  ]);
  expect((await owner.patch(`/api/v1/units/${unit.id}`, { data: { sunatCode: "HUR" } })).status()).toBe(200);
});

test.describe("refuse", () => {
  test("a factura without a valid RUC", async ({ newClient }) => {
    const { owner, main, person, factura } = await setUp(newClient);
    const error = [409, "Para emitir una factura el cliente debe tener un RUC válido."];
    for (const customerId of [undefined, null, person.id]) {
      expect(await errorOf(await issue(owner, factura({ customerId })))).toEqual(error);
    }
    expect(await documentsOf(owner)).toEqual([]);
    expect(await lastNumber(owner, main.id, "factura")).toBeNull();
  });

  test("invalid data", async ({ newClient }) => {
    const { owner, nail, sale } = await setUp(newClient);
    const field = (name: string) => `Dato inválido en "${name}".`;
    const line = (more: object) => ({ lines: [{ productId: nail.id, quantity: "1", unitPrice: "1", ...more }] });
    const bad: [object, string][] = [
      [{ branchId: undefined }, field("branchId")],
      [{ branchId: "x" }, field("branchId")],
      [{ type: "ticket" }, field("type")],
      [{ customerId: "x" }, field("customerId")],
      [{ currency: "EUR" }, field("currency")],
      [{ lines: [] }, field("lines")],
      [{ lines: undefined }, field("lines")],
      [{ lines: Array(501).fill(sale().lines[0]) }, field("lines")],
      [line({ quantity: 1 }), field("lines.0.quantity")],
      [line({ quantity: "0" }), field("lines.0.quantity")],
      [line({ quantity: "-1" }), field("lines.0.quantity")],
      [line({ quantity: "1.00001" }), field("lines.0.quantity")],
      [line({ quantity: "1e3" }), field("lines.0.quantity")],
      [line({ unitPrice: "0.0" }), field("lines.0.unitPrice")],
      [line({ unitPrice: "1,5" }), field("lines.0.unitPrice")],
      [line({ unitPrice: undefined }), field("lines.0.unitPrice")],
      [line({ description: " " }), field("lines.0.description")],
      [line({ description: "x".repeat(501) }), field("lines.0.description")],
      [line({ productId: undefined }), field("lines.0.description")],
      [line({ unit: "NIU" }), field("lines.0.unit")],
      [line({ productId: undefined, description: "x", unit: "UND" }), field("lines.0.unit")],
      // Never typed: the API gives them.
      [{ number: 5 }, "Datos inválidos."],
      [{ issueDate: "2026-01-01" }, "Datos inválidos."],
      [line({ igv: "0" }), field("lines.0")],
    ];
    for (const [change, error] of bad) {
      expect(await errorOf(await issue(owner, sale(change))), JSON.stringify(change).slice(0, 80)).toEqual([
        400,
        error,
      ]);
    }
    const withoutKey = await owner.post(PATH, { data: sale() });
    expect(await errorOf(withoutKey)).toEqual([400, "Falta la clave de operación (Idempotency-Key)."]);
    expect(await documentsOf(owner)).toEqual([]);
  });

  test("what does not exist, is deactivated or is not a customer", async ({ newClient }) => {
    const { owner, main, north, nail, add, sale } = await setUp(newClient);
    const line = { quantity: "1", unitPrice: "1" };
    expect(await errorOf(await issue(owner, sale({ branchId: UNKNOWN })))).toEqual([404, "Sucursal no encontrada."]);
    expect(await errorOf(await issue(owner, sale({ customerId: UNKNOWN })))).toEqual([404, "Cliente no encontrado."]);
    expect(await errorOf(await issue(owner, sale({ lines: [{ ...line, productId: UNKNOWN }] })))).toEqual([
      404,
      "Producto no encontrado.",
    ]);
    const supplier = await add({
      docType: "ruc",
      docNumber: "20999999108",
      name: "Solo provee",
      ...{ isCustomer: false, isSupplier: true },
    });
    expect(await errorOf(await issue(owner, sale({ customerId: supplier.id })))).toEqual([
      409,
      '"Solo provee" no está registrado como cliente.',
    ]);
    const short = await add({ docType: "ce", docNumber: "ABCD1", name: "Li" });
    expect(await errorOf(await issue(owner, sale({ customerId: short.id })))).toEqual([
      409,
      "SUNAT no aceptaría los datos de este cliente. Revisa su documento y su nombre.",
    ]);
    expect(
      await errorOf(await issue(owner, sale({ lines: [{ ...line, description: "x", unitPrice: "0.01" }] }))),
    ).toEqual([409, "El importe de la línea 1 es demasiado pequeño para un comprobante."]);
    await owner.patch(`/api/v1/products/${nail.id}`, { data: { active: false } });
    expect(await errorOf(await issue(owner, sale()))).toEqual([
      409,
      'El producto "Clavo 2 pulgadas" está desactivado.',
    ]);
    await owner.patch(`/api/v1/branches/${north.id}`, { data: { active: false } });
    expect(
      await errorOf(await issue(owner, sale({ branchId: north.id, lines: [{ ...line, description: "x" }] }))),
    ).toEqual([409, 'La sucursal "Norte" está desactivada.']);
    expect(await documentsOf(owner)).toEqual([]);
    expect(await lastNumber(owner, main.id, "boleta")).toBeNull();
  });

  test("more than there is, if the company does not sell without stock", async ({ newClient }) => {
    const { owner, main, sale } = await setUp(newClient);
    await owner.patch("/api/v1/company", { data: { allowNegativeStock: false } });
    const [status, error] = await errorOf(await issue(owner, sale()));
    expect([status, error]).toEqual([
      409,
      'No hay stock suficiente de "Clavo 2 pulgadas" en "Almacén principal": hay 0 y necesitas 2.',
    ]);
    expect(await lastNumber(owner, main.id, "boleta")).toBeNull();
  });
});

test.describe("who", () => {
  test("no session, and a business without a company", async ({ request, newClient }) => {
    const data = { branchId: UNKNOWN, type: "boleta", lines: [{ description: "x", quantity: "1", unitPrice: "1" }] };
    expect((await issue(request, data)).status()).toBe(401);
    const nobody = await newClient(newTenantId(), "owner");
    expect(await errorOf(await issue(nobody, data))).toEqual([404, "Sucursal no encontrada."]);
  });

  test("only sales and the owner", async ({ newClient }) => {
    const { tenantId, sale } = await setUp(newClient);
    for (const role of ["warehouse", "accountant"] as const) {
      const client = await newClient(tenantId, role);
      expect(await errorOf(await issue(client, sale())), role).toEqual([403, "No tienes permiso para hacer esto."]);
    }
    expect((await issue(await newClient(tenantId, "sales"), sale())).status()).toBe(201);
  });

  test("only in their branches", async ({ newClient, newBranchClient }) => {
    const { owner, tenantId, main, north, sale } = await setUp(newClient);
    const seller = await newBranchClient(tenantId, [north.id], "sales");
    expect(await errorOf(await issue(seller, sale()))).toEqual([403, "No tienes acceso a esta sucursal."]);
    expect((await issue(seller, sale({ branchId: north.id }))).status()).toBe(201);
    const both = await newBranchClient(tenantId, [north.id], "sales", "accountant");
    expect(await errorOf(await issue(both, sale()))).toEqual([403, "En esta sucursal solo puedes consultar."]);
    const none = await newBranchClient(tenantId, [], "sales");
    expect((await issue(none, sale())).status()).toBe(403);
    expect(await lastNumber(owner, main.id, "boleta")).toBeNull();
  });

  test("never with the data of another business", async ({ newClient }) => {
    const [mine, other] = [await setUp(newClient), await setUp(newClient)];
    const attempts: [object, string][] = [
      [{ branchId: other.main.id }, "Sucursal no encontrada."],
      [{ customerId: other.person.id }, "Cliente no encontrado."],
      [{ lines: other.sale().lines }, "Producto no encontrado."],
    ];
    for (const [change, error] of attempts) {
      expect(await errorOf(await issue(mine.owner, mine.sale(change)))).toEqual([404, error]);
    }
    expect(await documentsOf(other.owner)).toEqual([]);
  });
});

test.describe("once", () => {
  test("the same request sent again gives the same document", async ({ newClient }) => {
    const { owner, main, sale } = await setUp(newClient);
    const key = randomUUID();
    // Also when all of them arrive together.
    const responses = await Promise.all([1, 2, 3, 4].map(() => issue(owner, sale(), key)));
    const bodies = await Promise.all(responses.map((response) => response.json()));
    for (const [index, response] of responses.entries()) {
      expect(response.status()).toBe(201);
      expect(bodies[index]).toEqual(bodies[0]);
    }
    expect(responses.filter((response) => response.headers()["idempotency-replayed"] === "true")).toHaveLength(3);
    expect(await documentsOf(owner)).toHaveLength(1);
    expect(await lastNumber(owner, main.id, "boleta")).toBe(1);
    expect((await issue(owner, sale({ type: "factura" }), key)).status()).toBe(422);
  });

  test("a failed answer says that nothing was saved with its key", async ({ newClient }) => {
    const { owner, sale, factura } = await setUp(newClient);
    const key = randomUUID();
    const refused = await issue(owner, factura({ customerId: null }), key);
    expect(refused.status()).toBe(409);
    expect(refused.headers()["idempotency-not-saved"]).toBe("true");
    // Refused before looking at the key: it proves nothing.
    expect((await issue(owner, { type: "boleta" }, key)).headers()["idempotency-not-saved"]).toBeUndefined();
    expect((await issue(owner, sale(), key)).status()).toBe(201);
    const other = await issue(owner, sale({ currency: "USD" }), key);
    expect(other.status()).toBe(422);
    expect(other.headers()["idempotency-not-saved"]).toBeUndefined();
  });

  test("50 documents at once in a series get 50 consecutive numbers", async ({ newClient }) => {
    const { owner, main, north, sale } = await setUp(newClient);
    const all = Array.from({ length: 50 }, () => issue(owner, sale()));
    const elsewhere = Array.from({ length: 5 }, () => issue(owner, sale({ branchId: north.id })));
    const numbersOf = async (requests: ReturnType<typeof issue>[]) => {
      const responses = await Promise.all(requests);
      expect(responses.map((response) => response.status())).toEqual(responses.map(() => 201));
      const bodies = await Promise.all(responses.map((response) => response.json()));
      return bodies.map(({ document }) => document.number).sort((a, b) => a - b);
    };
    const [mine, theirs] = await Promise.all([numbersOf(all), numbersOf(elsewhere)]);
    expect(mine).toEqual(Array.from({ length: 50 }, (_, index) => index + 1));
    expect(theirs).toEqual([1, 2, 3, 4, 5]);
    expect(await lastNumber(owner, main.id, "boleta")).toBe(50);
  });
});
