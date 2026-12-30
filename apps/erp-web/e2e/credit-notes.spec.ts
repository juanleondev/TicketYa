import type { Page } from "@playwright/test";
import { comeBack, expect, type Tenant, test } from "./helpers";
import { openShop } from "./stock-data";

interface Sale {
  document: { id: string; status: string; payment: { balance: string } };
}

/** A shop with 50 nails, and how to sell 3 of them and a cut: a document of S/ 50 that SUNAT accepts. */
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
  const read = async (id: string) => (await tenant.read<Sale>(`/api/v1/sales-documents/${id}`)).document;
  const sell = async (data: object = {}) => {
    const body = {
      ...{ branchId: shop.center.id, type: "factura", customerId: party.id, payment: { condition: "credit" } },
      lines: [
        { productId: nail, quantity: "3", unitPrice: "10" },
        { description: "Corte", unit: "ZZ", quantity: "1", unitPrice: "20" },
      ],
      ...data,
    };
    const { document } = await tenant.write<Sale>("POST", "/api/v1/sales-documents", body);
    await expect.poll(async () => (await read(document.id)).status, { timeout: 20_000 }).toBe("accepted");
    return document.id;
  };
  const notes = async (id: string) =>
    (await tenant.read<{ total: number }>(`/api/v1/sales-documents?affectedId=${id}`)).total;
  return { sell, read, notes, shop };
}

const review = (page: Page) => page.getByRole("button", { name: "Revisar y emitir" }).click();
const confirm = (page: Page) => page.getByRole("button", { name: "Emitir nota de crédito" }).click();
const effect = (page: Page) => page.getByRole("complementary", { name: "Qué va a cambiar" });
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });

test("a part comes back: the stock and the debt, before and after", async ({ page, tenant }) => {
  const { sell, read } = await setUp(tenant);
  const id = await sell();
  await page.goto(`/sales/${id}`);
  await page.getByRole("link", { name: "Nota de crédito" }).click();
  await expect(page.getByText("De la factura F001-1 · Constructora Peñón S.A.")).toBeVisible();

  await review(page);
  await expect(page.getByText("Elige el motivo.")).toBeVisible();
  await page.getByLabel(/^Devolución por ítem/).check();
  await expect(page.getByText("Escribe cuánto te devuelven.")).toBeVisible();
  const quantity = page.getByLabel("Cantidad de Clavo de acero");
  await quantity.fill("4");
  await quantity.blur();
  await expect(page.getByText("Quedan 3.", { exact: true })).toBeVisible();
  await quantity.fill("2");
  await expect(page.getByText("Dinos si vuelven.")).toBeVisible();
  await expect(effect(page)).toContainText("El stock depende");
  await page.getByLabel(/^Sí, vuelven/).check();
  await expect(effect(page)).toContainText("S/ 50.00 → S/ 30.00");
  await expect(effect(page).getByRole("list", { name: "Stock" })).toContainText("47 → 49");

  await review(page);
  await confirm(page);
  await expect(heading(page, "Nota de crédito de factura FC01-1")).toBeVisible();
  // Without a reload, once SUNAT accepts it.
  await expect(page.getByRole("row").filter({ hasText: "Devolución de cliente" })).toContainText("49", {
    timeout: 30_000,
  });
  expect((await read(id)).payment.balance).toBe("30.00");
  await page.getByRole("link", { name: "F001-1" }).click();
  await expect(heading(page, "Factura F001-1")).toBeVisible();
  await expect(page.getByRole("region", { name: "Notas de crédito" })).toContainText("Devolución por ítem");
  await expect(page.getByRole("region", { name: "Pago" })).toContainText("S/ 30.00");

  // The next one only has what is left.
  await page.getByRole("link", { name: "Nota de crédito" }).click();
  await expect(page.getByText("ya tiene notas de crédito")).toBeVisible();
  await expect(page.getByLabel(/^Devolución total/)).toHaveCount(0);
  await page.getByLabel(/^Descuento por ítem/).check();
  await page.getByLabel("Descuento de Corte").fill("5.50");
  await expect(effect(page)).toContainText("S/ 30.00 → S/ 24.50");
  await expect(effect(page)).toContainText("El stock no cambia.");
});

test("a paid boleta: no discounts, and money to give back", async ({ page, tenant }) => {
  const { sell } = await setUp(tenant);
  const cash = { condition: "cash", payments: [{ method: "cash" }] };
  const id = await sell({ type: "boleta", customerId: null, payment: cash });
  await page.goto(`/sales/${id}/credit-note`);
  await expect(page.getByLabel(/^Devolución por ítem/)).toBeVisible();
  await expect(page.getByLabel(/^Descuento por ítem/)).toHaveCount(0);
  await page.getByLabel(/^Anulación de la operación/).check();
  await page.getByLabel(/^No vuelven/).check();
  await expect(effect(page)).toContainText("Por devolver al clienteS/ 50.00");
  await page.getByLabel(/^Explicación/).fill("Se registró dos veces");
  await review(page);
  await confirm(page);
  await expect(heading(page, "Nota de crédito de boleta BC01-1")).toBeVisible();
  await expect(page.getByText("Se registró dos veces")).toBeVisible();
  await expect(page.getByRole("link", { name: "Nota de crédito", exact: true })).toHaveCount(0);
});

test("without an answer it is never issued twice", async ({ page, tenant }) => {
  const { sell, notes } = await setUp(tenant);
  const id = await sell();
  await page.clock.install();
  await page.goto(`/sales/${id}/credit-note`);
  await page.getByLabel(/^Devolución por ítem/).check();
  await page.getByLabel("Cantidad de Corte").fill("1");
  await review(page);
  // It arrives, but its answer does not.
  await page.route("**/credit-notes", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await confirm(page);
  await expect(page.getByText("No sabemos si la nota se emitió")).toBeVisible();
  await page.unroute("**/credit-notes");
  // Now nothing is left of that line, but the note is still the one that was sent.
  await comeBack(page);
  await expect(page.getByText("Es por S/ 20.00")).toBeVisible();
  // Leaving asks first: the key of the note would be lost.
  await page.getByRole("link", { name: "Ver el comprobante" }).click();
  await page.getByRole("button", { name: "Seguir editando" }).click();
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(heading(page, "Nota de crédito de factura FC01-1")).toBeVisible();
  expect(await notes(id)).toBe(1);
});

test("what was credited meanwhile is not offered again", async ({ page, tenant }) => {
  const { sell } = await setUp(tenant);
  const id = await sell();
  await page.goto(`/sales/${id}/credit-note`);
  await page.getByLabel(/^Devolución por ítem/).check();
  await page.getByLabel("Cantidad de Corte").fill("1");
  await review(page);
  const lines = [{ position: 2, quantity: "1" }];
  const other = { reasonCode: "07", reason: "Otra", returnsGoods: false, lines };
  await tenant.write("POST", `/api/v1/sales-documents/${id}/credit-notes`, other);
  await confirm(page);
  await expect(page.getByText("De la línea 2 quedan 0 por devolver.")).toBeVisible();
  await expect(page.getByLabel("Cantidad de Corte")).toHaveCount(0);
  await expect(page.getByLabel("Cantidad de Clavo de acero")).toBeVisible();
});

test("a whole return is not offered once another note took a part", async ({ page, tenant }) => {
  const { sell } = await setUp(tenant);
  const id = await sell();
  await page.clock.install();
  await page.goto(`/sales/${id}/credit-note`);
  await page.getByLabel(/^Devolución total/).check();
  await page.getByLabel(/^No vuelven/).check();
  const lines = [{ position: 2, quantity: "1" }];
  const other = { reasonCode: "07", reason: "Otra", returnsGoods: false, lines };
  await tenant.write("POST", `/api/v1/sales-documents/${id}/credit-notes`, other);
  await comeBack(page);
  await expect(page.getByLabel(/^Devolución total/)).toHaveCount(0);
  await review(page);
  await expect(page.getByText("Elige el motivo.")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("only the owner, and only of what SUNAT accepted", async ({ page, tenant }) => {
  const { sell, shop } = await setUp(tenant);
  const id = await sell();
  const lines = [{ description: "Corte [sunat:rejected]", quantity: "1", unitPrice: "20" }];
  const payment = { condition: "cash", payments: [{ method: "cash" }] };
  const body = { branchId: shop.center.id, type: "boleta", customerId: null, lines, payment };
  const rejected = (await tenant.write<Sale>("POST", "/api/v1/sales-documents", body)).document.id;
  await page.goto(`/sales/${rejected}/credit-note`);
  await expect(page.getByText("No se puede acreditar")).toBeVisible();
  await page.goto(`/sales/${rejected.replace(/.{4}$/, "ffff")}/credit-note`);
  await expect(page.getByText("No encontramos este comprobante")).toBeVisible();
  await tenant.signIn("sales");
  await page.goto(`/sales/${id}/credit-note`);
  await expect(page.getByText("Solo el dueño emite notas de crédito")).toBeVisible();
  await page.goto(`/sales/${id}`);
  await expect(heading(page, "Factura F001-1")).toBeVisible();
  await expect(page.getByRole("link", { name: "Nota de crédito" })).toHaveCount(0);
});
