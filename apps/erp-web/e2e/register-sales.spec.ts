import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { parseMessage, type SaleIssuedV1 } from "@ticketya/contracts";
import { samples } from "@ticketya/contracts/samples";
import { openDb } from "../../erp-api/src/lib/db";
import { issueRequestedDocuments } from "../../erp-api/src/services/register-sale-documents";
import { receiveSaleMessage, type SaleMessage } from "../../erp-api/src/services/register-sales";
import { addTicketyaStores, expect, type Tenant, test } from "./helpers";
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

test("a document that SUNAT rejects is issued again, and a void at the register ends with its credit note", async ({
  page,
  tenant,
}, { config }) => {
  const { sale, drill } = await setUp(
    tenant,
    await addTicketyaStores(config, tenant, ["Tienda Centro", "Tienda Nueva"]),
  );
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
