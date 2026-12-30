import { randomUUID } from "node:crypto";
import type { FullConfig, Page } from "@playwright/test";
import { parseMessage, type SaleIssuedV1 } from "@ticketya/contracts";
import { samples } from "@ticketya/contracts/samples";
import { openDb } from "../../erp-api/src/lib/db";
import { issueRequestedDocuments } from "../../erp-api/src/services/register-sale-documents";
import { receiveSaleMessage, type SaleMessage } from "../../erp-api/src/services/register-sales";
import { addTicketyaStores, expect, type Tenant, test, ticketyaSql } from "./helpers";
import { openShop } from "./stock-data";

const PATH = "/sales/registers";
const rows = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
const dialog = (page: Page) => page.getByRole("dialog");
const identityOf = ({ saleNoteId, series, number, store }: SaleIssuedV1) => ({ saleNoteId, series, number, store });
const wrongRuc = { docType: "ruc", docNumber: "20999999999", name: "Cliente S.A.C." } as const;

/** What the queue brings from TicketYa. The whole way, from the register, is in the e2e of the API. */
async function receive(tenantId: string, messages: SaleMessage[]) {
  const connectionString = process.env.ERP_E2E_DATABASE_URL ?? "";
  const { db, close } = openDb({ ERP_DB: { connectionString } } as Parameters<typeof openDb>[0]);
  try {
    for (const message of messages) await receiveSaleMessage(db, message);
    await issueRequestedDocuments(db, { tenantId });
  } finally {
    await close();
  }
}

/** A shop whose store "Tienda Centro" is linked to a branch, and "Tienda Nueva" is not. */
async function setUp(tenant: Tenant, stores: string[]) {
  const shop = await openShop(tenant);
  const [centro = "", nueva = ""] = stores;
  await tenant.write("PATCH", `/api/v1/branches/${shop.center.id}`, { storeId: centro });
  const drill = await shop.add("Taladro percutor");
  let number = 0;
  const sale = (more: Partial<SaleIssuedV1> = {}, freeText = false) => {
    number += 1;
    const line = { quantity: 2, unitPrice: 12_990, discount: 0, total: 25_980 };
    const data: SaleIssuedV1 = {
      ...samples.saleWithoutDocument.data,
      saleNoteId: randomUUID(),
      number,
      store: { id: centro, name: "Tienda Centro" },
      items: [
        freeText
          ? { ...line, id: randomUUID(), description: "Broca suelta", source: "free_text", productId: null }
          : { ...line, id: randomUUID(), description: "Taladro percutor", source: "erp", productId: drill },
      ],
      subtotal: 25_980,
      itemsDiscount: 0,
      discount: 0,
      total: 25_980,
      payments: [{ id: randomUUID(), kind: "cash", methodName: "Efectivo", amount: 25_980, reference: null }],
      ...more,
    };
    const message = { ...samples.saleWithoutDocument, id: randomUUID(), tenantId: tenant.id, data };
    return parseMessage(message) as SaleMessage & { data: SaleIssuedV1 };
  };
  return { ...shop, drill, sale, nueva: { store: { id: nueva, name: "Tienda Nueva" } } };
}

test("shows what each sale needs, and links the store of those without a branch", async ({ page, tenant }, {
  config,
}) => {
  const stores = await addTicketyaStores(config, tenant, ["Tienda Centro", "Tienda Nueva"]);
  const { sale, nueva } = await setUp(tenant, stores);
  const { series } = samples.saleWithoutDocument.data;
  await receive(tenant.id, [
    sale(),
    sale({ requestedDocument: "boleta" }),
    sale({}, true),
    sale(nueva),
    sale({ requestedDocument: "factura", customer: wrongRuc }),
  ]);
  await page.goto("/sales");
  await page.getByRole("link", { name: "Ventas de cajas" }).click();
  await expect(rows(page)).toHaveCount(4);
  const row = (number: number) => rows(page).filter({ hasText: `${series}-${number}` });
  await expect(row(1)).toContainText("Sin comprobante");
  await expect(row(2)).toContainText("B001-1");
  await expect(row(3)).toContainText("Tiene ítems por revisar");
  await expect(row(5)).toContainText("El RUC del cliente no es válido.");

  const todo = page.getByLabel("Por resolver");
  await todo.selectOption({ label: "Ítems por revisar" });
  await expect(rows(page)).toHaveCount(1);
  await expect(row(3)).toBeVisible();
  await todo.selectOption({ label: "Comprobante por emitir" });
  await expect(row(5)).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
  await todo.selectOption({ label: "Todo" });
  await page.getByRole("searchbox").fill(`${series}-2`);
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("searchbox").fill("Juan Pérez");
  await expect(page.getByText("No hay resultados")).toBeVisible();

  // It is in no branch, so without the notice nobody would find it.
  await expect(page.getByText("Una venta no tiene sucursal")).toBeVisible();
  await page.getByRole("link", { name: "Ver la venta" }).click();
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("link", { name: `${series}-4` }).click();
  await expect(page.getByText("Todavía no descuenta stock")).toBeVisible();
  await page.getByRole("button", { name: "Reintentar ahora" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "sucursal" }).last()).toBeVisible();

  const { branches } = await tenant.read<{ branches: { id: string; name: string }[] }>("/api/v1/branches");
  const norte = branches.find(({ name }) => name === "Norte")?.id;
  await tenant.write("PATCH", `/api/v1/branches/${norte}`, { storeId: stores[1] });
  await page.reload();
  await expect(page.getByText("Todavía no descuenta stock")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Movimientos de stock" })).toContainText("-2");
  await expect(page.getByText("Sin comprobante")).toBeVisible();
});

test("issues the document that a wrong RUC stopped, with the right customer", async ({ page, tenant }, { config }) => {
  const { sale } = await setUp(tenant, await addTicketyaStores(config, tenant, ["Tienda Centro", "Tienda Nueva"]));
  const party = { docType: "ruc", docNumber: "20999999027", name: "Constructora Prueba S.A.", isCustomer: true };
  await tenant.write("POST", "/api/v1/parties", party);
  await receive(tenant.id, [sale({ requestedDocument: "factura", customer: wrongRuc })]);
  await page.goto(`${PATH}?todo=document`);
  await rows(page).getByRole("link").first().click();
  await expect(page.getByText("No se pudo emitir la factura")).toBeVisible();
  await page.getByRole("button", { name: "Emitir comprobante" }).click();
  const submit = dialog(page).getByRole("button", { name: "Emitir factura" });
  await submit.click();
  await expect(dialog(page).getByText("Elige el cliente.")).toBeVisible();
  await dialog(page).getByRole("combobox", { name: "Buscar cliente" }).fill("20999999027");
  await page.getByRole("option", { name: "Constructora Prueba" }).click();
  await submit.click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText("Con comprobante")).toBeVisible();
  await page.getByRole("link", { name: "F001-1" }).click();
  await expect(page.getByRole("heading", { name: "Factura F001-1" })).toBeVisible();
  await expect(page.getByText("S/ 259.80").first()).toBeVisible();
  await expect(page.getByText("Este comprobante no movió stock.")).toBeVisible();
});

test("registering the customer from there issues nothing by itself, and a boleta needs no customer", async ({
  page,
  tenant,
}, { config }) => {
  const { sale } = await setUp(tenant, await addTicketyaStores(config, tenant, ["Tienda Centro", "Tienda Nueva"]));
  await receive(tenant.id, [sale({ requestedDocument: "factura", customer: wrongRuc })]);
  await page.goto(PATH);
  await rows(page).getByRole("link").first().click();
  await page.getByRole("button", { name: "Emitir comprobante" }).click();
  await dialog(page).getByText("Boleta", { exact: true }).click();
  await dialog(page).getByRole("button", { name: "Nuevo cliente" }).click();
  const customer = dialog(page).last();
  await customer.getByLabel("Documento").selectOption("DNI");
  await customer.getByLabel("Número", { exact: true }).fill("87654321");
  await expect(customer.getByLabel("Nombre completo")).toHaveValue("PERSONA DE PRUEBA 321");
  await customer.getByRole("button", { name: "Guardar" }).click();
  await expect(dialog(page).getByText("DNI 87654321")).toBeVisible();
  expect((await tenant.read<{ total: number }>("/api/v1/sales-documents")).total).toBe(0);
  await dialog(page).getByText("Sin datos", { exact: true }).click();
  await dialog(page).getByRole("button", { name: "Emitir boleta" }).click();
  await expect(page.getByRole("link", { name: "B001-1" })).toBeVisible();
});

test("the accountant reads them and solves nothing", async ({ page, tenant }, { config }) => {
  const { sale } = await setUp(tenant, await addTicketyaStores(config, tenant, ["Tienda Centro", "Tienda Nueva"]));
  await receive(tenant.id, [sale({ requestedDocument: "factura", customer: wrongRuc })]);
  await tenant.signIn("accountant");
  await page.goto(PATH);
  await rows(page).getByRole("link").first().click();
  await expect(page.getByText("El RUC del cliente no es válido.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Emitir comprobante" })).toHaveCount(0);
  await page.goto(`${PATH}/${randomUUID()}`);
  await expect(page.getByText("No encontramos esta venta")).toBeVisible();
});

/** The same sales in TicketYa, two hours old unless they are `recent`: those are not compared yet. */
async function sellInTicketYa(
  config: FullConfig,
  tenant: Tenant,
  sales: { data: SaleIssuedV1; total?: number; voided?: boolean; confirmed?: boolean; recent?: boolean }[],
) {
  const [user, register, ago] = [randomUUID(), randomUUID(), Date.now() - 2 * 3_600_000];
  const storeId = sales[0]?.data.store.id;
  const rows = sales.map(({ data, total = data.total, voided = false, recent = false }) => {
    const { saleNoteId: id, series, number, issuedAt } = data;
    const state = voided ? `'voided', ${ago}` : "'issued', NULL";
    return `('${id}', '${tenant.id}', '${data.store.id}', '${register}', '${series}', ${number}, '${user}', ${total}, 0, 0, ${total}, ${state}, ${Date.parse(issuedAt)}, ${recent ? Date.now() : ago}, ${ago}, ${ago})`;
  });
  const events = sales.map(
    ({ data, confirmed = true }) =>
      `('${randomUUID()}', '${tenant.id}', 'sale_note.issued', '${data.saleNoteId}', '{}', ${ago}, ${confirmed ? ago : "NULL"})`,
  );
  await ticketyaSql(
    config,
    `INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES ('${user}', 'Luis Soto', '${user}@example.com', 0, 0, 0);
    INSERT INTO register (id, tenant_id, store_id, name, series, created_at, updated_at) VALUES ('${register}', '${tenant.id}', '${storeId}', 'Caja 1', 'NV01', 0, 0);
    INSERT INTO sale_note (id, tenant_id, store_id, register_id, series, number, seller_id, subtotal, items_discount, discount, total, status, voided_at, issued_at, received_at, created_at, updated_at) VALUES ${rows.join(", ")};
    INSERT INTO domain_event (id, tenant_id, type, aggregate_id, payload, created_at, confirmed_at) VALUES ${events.join(", ")}`,
  );
}

test("the daily check says which sales are not the same in TicketYa, and why", async ({ page, tenant }, { config }) => {
  const { sale } = await setUp(tenant, await addTicketyaStores(config, tenant, ["Tienda Centro", "Tienda Nueva"]));
  const issuedAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const [same, gone, other, lost] = Array.from({ length: 4 }, () => sale({ issuedAt })) as [
    ReturnType<typeof sale>,
    ReturnType<typeof sale>,
    ReturnType<typeof sale>,
    ReturnType<typeof sale>,
  ];
  await page.goto(`${PATH}/differences`);
  await expect(page.getByText("Sin ventas en los últimos 7 días")).toBeVisible();

  await receive(tenant.id, [same, gone, other]);
  await sellInTicketYa(config, tenant, [
    same,
    { ...gone, voided: true },
    { ...other, total: 26_000 },
    { ...lost, confirmed: false },
  ]);
  await page.goto(PATH);
  await expect(page.getByText("3 ventas no coinciden con TicketYa")).toBeVisible();
  await page.getByRole("link", { name: "Ver qué pasó" }).click();
  await expect(page).toHaveURL(`${PATH}/differences`);
  const list = page.getByRole("region", { name: "3 ventas no coinciden" }).getByRole("listitem");
  const about = ({ data }: typeof same) => list.filter({ hasText: `${data.series}-${data.number}` });
  await expect(list).toHaveCount(3);
  await expect(about(gone)).toContainText("Anulada en TicketYa, pero no en el ERP");
  await expect(about(other)).toContainText("En TicketYa es S/ 260.00 y en el ERP S/ 259.80");
  await expect(about(lost)).toContainText("Todavía no llega al ERP");
  await expect(about(lost).getByRole("link")).toHaveCount(0);
  const totals = rows(page).filter({ hasText: "no coinciden" }).first();
  await expect(totals).toContainText("3 ventas");

  await about(other).getByRole("link").click();
  await expect(page).toHaveURL(/registers\/[0-9a-f-]{36}$/);
  await page.goBack();
  await page.getByLabel("Hasta").fill("01/01/2020");
  await page.getByLabel("Hasta").press("Enter");
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await page.getByLabel("Desde").fill("01/10/2019");
  await page.getByLabel("Desde").press("Enter");
  await expect(page.getByText("Elige como máximo 31 días.")).toBeVisible();
});

test("the daily check is quiet when they are the same, and says so when TicketYa does not answer", async ({
  page,
  tenant,
}, { config }) => {
  const { sale } = await setUp(tenant, await addTicketyaStores(config, tenant, ["Tienda Centro", "Tienda Nueva"]));
  const same = sale({ issuedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() });
  await receive(tenant.id, [same]);
  await sellInTicketYa(config, tenant, [same]);
  await page.goto(PATH);
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("link", { name: "Cuadre con las cajas" }).click();
  await expect(page.getByText("Todas las ventas coinciden.")).toBeVisible();
  await expect(rows(page).first()).toContainText("Coincide");
  await expect(page.getByText(/no coincide/)).toHaveCount(0);

  await page.route("**/register-sales/differences*", (route) =>
    route.fulfill({ status: 503, json: { error: "No pudimos leer las ventas de tus cajas." } }),
  );
  await page.reload();
  await expect(page.getByText("No pudimos leer las ventas de tus cajas.")).toBeVisible();
});

test("the daily check tells what is on its way, and what is in no branch when one is chosen", async ({ page, tenant }, {
  config,
}) => {
  const stores = await addTicketyaStores(config, tenant, ["Tienda Centro", "Tienda Nueva"]);
  const { sale, nueva } = await setUp(tenant, stores);
  const issuedAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const [onItsWay, lost] = [sale({ issuedAt }), sale({ issuedAt, ...nueva })];
  await sellInTicketYa(config, tenant, [
    { ...onItsWay, confirmed: false, recent: true },
    { ...lost, confirmed: false },
  ]);
  await page.goto(`${PATH}/differences`);
  const branch = page.getByLabel("Sucursal", { exact: true });
  await branch.selectOption({ label: "Todas las sucursales" });
  await expect(page.getByRole("region", { name: "1 venta no coincide" }).getByRole("listitem")).toHaveCount(1);

  await branch.selectOption({ label: "Centro" });
  await expect(page.getByText("1 venta no coincide, de tiendas sin sucursal")).toBeVisible();
  await expect(page.getByText(/Tienes 1 venta en proceso/)).toBeVisible();
  await expect(rows(page).first()).toContainText("1 venta en proceso");
  await expect(page.getByText("Todas las ventas coinciden.")).toHaveCount(0);

  // Without any sale of its own, a branch says it too.
  await branch.selectOption({ label: "Norte" });
  await expect(page.getByText("Sin ventas en los últimos 7 días")).toBeVisible();
  await expect(page.getByRole("link", { name: "Enlazar la tienda" })).toHaveAttribute("href", "/settings/branches");
  await page.getByRole("link", { name: "Ventas de cajas", exact: true }).last().click();
  await expect(page.getByText("1 venta no coincide, de tiendas sin sucursal")).toBeVisible();
});

test("a document that SUNAT rejects is issued again, and a void at the register ends with its credit note", async ({
  page,
  tenant,
}, { config }) => {
  const { sale } = await setUp(tenant, await addTicketyaStores(config, tenant, ["Tienda Centro", "Tienda Nueva"]));
  const party = { docType: "ruc", docNumber: "20999999108", name: "Constructora Prueba S.A.", isCustomer: true };
  await tenant.write("POST", "/api/v1/parties", party);
  const customer = { docType: "ruc", docNumber: "20999999027", name: "Cliente [sunat:rejected]" } as const;
  const sold = sale({ requestedDocument: "factura", customer });
  await receive(tenant.id, [sold]);
  /** What the queue does: `receive` only saves. */
  const send = async (index: number) => {
    const { documents } = await tenant.read<{ documents: { id: string }[] }>("/api/v1/sales-documents");
    await tenant.write("POST", `/api/v1/sales-documents/${documents[index]?.id}/sending/retry`, {});
  };
  await send(0);
  await expect(async () => {
    await page.goto(`${PATH}?todo=document`);
    await expect(rows(page)).toContainText("SUNAT rechazó la factura F001-1.", { timeout: 2000 });
  }).toPass();
  await rows(page).getByRole("link").first().click();
  await expect(page.getByText("No se pudo emitir la factura")).toBeVisible();
  await page.getByRole("button", { name: "Emitir comprobante" }).click();
  // Not the same customer again without looking.
  await dialog(page).getByRole("combobox", { name: "Buscar cliente" }).fill("20999999108");
  await page.getByRole("option", { name: "Constructora Prueba" }).click();
  await dialog(page).getByRole("button", { name: "Emitir factura" }).click();
  await expect(page.getByRole("link", { name: "F001-2" })).toBeVisible();

  await receive(tenant.id, [
    parseMessage({
      ...samples.saleVoided,
      ...{ id: randomUUID(), tenantId: tenant.id },
      data: { ...samples.saleVoided.data, ...identityOf(sold.data) },
    }) as SaleMessage,
  ]);
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("Anulada", { exact: true })).toBeVisible({ timeout: 2000 });
  }).toPass();
  await page.getByRole("link", { name: "F001-2" }).click();
  await expect(page.getByRole("heading", { name: "Factura F001-2" })).toBeVisible();
  await expect(page.getByText("FC01-1")).toBeVisible();
  await expect(page.getByText("Por devolver al cliente")).toHaveCount(0);
  const { movements } = await tenant.read<{ movements: { quantity: string; balance: string }[] }>(
    "/api/v1/stock/movements",
  );
  expect(movements).toMatchObject([{ quantity: "2.0000", balance: "0.0000" }, { quantity: "-2.0000" }]);
});
