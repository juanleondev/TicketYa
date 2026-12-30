import type { Page } from "@playwright/test";
import { toLimaDateString } from "@ticketya/shared";
import { expect, type Tenant, test } from "./helpers";
import { openShop } from "./stock-data";

const row = (page: Page, number: string) => page.getByRole("row").filter({ hasText: number });
const totals = (page: Page) => page.getByRole("region", { name: "Totales" });

/** Two branches with stock, and three documents: on credit, in dollars, and at once in the other branch. */
async function setUp(tenant: Tenant) {
  const shop = await openShop(tenant);
  const nail = await shop.add("Clavo de acero", { sku: "CLA-2", listPrice: "10" });
  await shop.move(nail, shop.center.warehouseId, "adjustment", "50");
  const { party } = await tenant.write<{ party: { id: string } }>("POST", "/api/v1/parties", {
    isCustomer: true,
    docType: "ruc",
    docNumber: "20999999027",
    name: "Constructora Peñón S.A.",
    paymentTermDays: 30,
    creditLimit: "1000",
  });
  await tenant.write("PUT", `/api/v1/exchange-rates/${toLimaDateString(new Date())}`, { buy: "3.7", sell: "3.75" });
  const cash = { condition: "cash", payments: [{ method: "wallet", reference: "0099" }] };
  const issue = async (data: object) => {
    const body = { branchId: shop.center.id, customerId: party.id, payment: cash, ...data };
    return (await tenant.write<{ document: { id: string } }>("POST", "/api/v1/sales-documents", body)).document.id;
  };
  const lines = [
    { productId: nail, quantity: "3", unitPrice: "10" },
    { description: "Corte", unit: "ZZ", quantity: "1", unitPrice: "20" },
  ];
  const onCredit = await issue({ type: "factura", lines, payment: { condition: "credit" } });
  const inDollars = await issue({ type: "factura", currency: "USD", lines });
  await issue({ type: "boleta", customerId: null, branchId: shop.north.id, lines });
  return { onCredit, inDollars };
}

test("lists the documents of the branch with their totals, and finds them", async ({ page, tenant }) => {
  await setUp(tenant);
  await page.goto("/sales");
  await expect(row(page, "F001-1")).toContainText("Constructora Peñón S.A.");
  await expect(row(page, "F001-1")).toContainText("Por cobrar");
  await expect(row(page, "F001-2")).toContainText("US$ 50.00");
  await expect(row(page, "F001-2")).toContainText("Pagado");
  await expect(row(page, "B002-1")).toHaveCount(0);
  await expect(totals(page)).toContainText("Vendido en solesS/ 50.00");
  await expect(totals(page)).toContainText("Vendido en dólaresUS$ 50.00");

  const search = page.getByRole("searchbox");
  await search.fill("F001-2");
  await expect(row(page, "F001-1")).toHaveCount(0);
  await expect(row(page, "F001-2")).toBeVisible();
  // Without the accent.
  await search.fill("penon");
  await expect(row(page, "F001-1")).toBeVisible();
  await search.fill("nadie");
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await page.getByLabel("Pago").selectOption("Por cobrar");
  await expect(row(page, "F001-2")).toHaveCount(0);
  await expect(row(page, "F001-1")).toBeVisible();
  await page.getByRole("button", { name: "Quitar filtros" }).click();

  await page.getByLabel("Sucursal").selectOption("Todas las sucursales");
  await expect(row(page, "B002-1")).toContainText("Norte");
  await expect(row(page, "B002-1")).toContainText("Sin datos");
  await expect(totals(page)).toContainText("S/ 100.00");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar a Excel" }).click();
  expect((await download).suggestedFilename()).toBe("ventas todas las sucursales.xlsx");
});

test("a document with its lines, payment and stock, as SUNAT accepts it", async ({ page, tenant }) => {
  await setUp(tenant);
  await page.goto("/sales");
  await page.getByRole("link", { name: "F001-1" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Factura F001-1" })).toBeVisible();
  // The one of the e2e is a fake. The screen learns it without a reload.
  await expect(page.getByText("Aceptado", { exact: true })).toBeVisible();
  await expect(page.getByText("Sin producto: por revisar")).toBeVisible();
  await expect(page.getByText("Al crédito")).toBeVisible();
  await expect(page.getByRole("list", { name: "Cuotas" })).toContainText("S/ 50.00");
  const move = page.getByRole("row").filter({ hasText: "Venta" });
  await expect(move).toContainText("-3");
  await expect(move).toContainText("47");
  // From the stock back to the document.
  await move.getByRole("link", { name: "Clavo de acero" }).click();
  await page.getByRole("link", { name: "Factura F001-2" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Factura F001-2" })).toBeVisible();
  await expect(page.getByText("S/ 3.75", { exact: false })).toBeVisible();
  await expect(page.getByRole("list", { name: "Pagos" })).toContainText("Billetera digital · N.º 0099");
});

test("a credit note is taken off what was sold, and leads to what it credits", async ({ page, tenant }) => {
  const { inDollars } = await setUp(tenant);
  type Status = { document: { status: string } };
  await expect
    .poll(async () => (await tenant.read<Status>(`/api/v1/sales-documents/${inDollars}`)).document.status, {
      timeout: 20_000,
    })
    .toBe("accepted");
  await tenant.write("POST", `/api/v1/sales-documents/${inDollars}/credit-notes`, {
    reasonCode: "07",
    reason: "Devolvió uno",
    returnsGoods: true,
    lines: [{ position: 1, quantity: "1" }],
  });
  await page.goto("/sales");
  await expect(row(page, "FC01-1")).toContainText("Nota de crédito");
  await expect(row(page, "FC01-1")).toContainText(/-.*10\.00/);
  await expect(totals(page)).toContainText("Vendido en dólaresUS$ 40.00");
  await page.getByRole("link", { name: "FC01-1" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Nota de crédito de factura FC01-1" })).toBeVisible();
  await expect(page.getByText("Devolvió uno")).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "F001-2" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Factura F001-2" })).toBeVisible();
});

test("what is not there, or not theirs, and a list that fails", async ({ page, tenant }) => {
  const { onCredit } = await setUp(tenant);
  await page.goto("/sales/x");
  await expect(page.getByText("No encontramos este comprobante")).toBeVisible();
  await tenant.signIn("warehouse");
  await page.goto(`/sales/${onCredit}`);
  await expect(page.getByRole("heading", { level: 1, name: "Factura F001-1" })).toBeVisible();
  await page.route("**/api/v1/sales-documents/search", (route) => route.abort());
  await page.getByRole("link", { name: "Ventas" }).first().click();
  await expect(page.getByText("No se pudo cargar la información")).toBeVisible();
  await page.unroute("**/api/v1/sales-documents/search");
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(row(page, "F001-1")).toBeVisible();
});
