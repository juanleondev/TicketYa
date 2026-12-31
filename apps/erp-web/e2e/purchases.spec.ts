import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { expect, type Tenant, test } from "./helpers";
import { dayAgo, display, openBuyer } from "./purchase-data";

const rows = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
const pickBranch = (page: Page, label: string) => page.getByLabel("Sucursal", { exact: true }).selectOption({ label });
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const plain = (text: string | null) => (text ?? "").replace(/\s/g, " ");

/** Three in Centro: in soles, in dollars and a draft; and one in Norte. */
async function bought(tenant: Tenant) {
  const shop = await openBuyer(tenant);
  const soles = await shop.buy({ series: "F001", number: "123", issueDate: dayAgo(5), paymentTermDays: 30 });
  const dollars = await shop.buy({
    supplierId: shop.factory,
    series: "E001",
    number: "77",
    issueDate: dayAgo(2),
    currency: "USD",
    exchangeRate: "3.5",
    discount: "2",
  });
  const draft = await shop.buy({ draft: true, supplierId: null, series: null, number: null, issueDate: null });
  await shop.buy({ warehouseId: shop.north.warehouseId, number: "900" });
  return { ...shop, soles, dollars, draft };
}

test("lists the purchases of the branch and opens one", async ({ page, tenant }) => {
  await bought(tenant);
  await page.goto("/sales");
  await page.getByRole("link", { name: "Compras" }).click();
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).nth(0)).toContainText("Borrador");
  await expect(rows(page).nth(0)).toContainText("Sin proveedor");
  expect(plain(await rows(page).nth(1).textContent())).toContain("US$ 21.24");
  expect(plain(await rows(page).nth(2).textContent())).toContain("S/ 23.60");
  await expect(rows(page).nth(2)).toContainText("30 días");
  // Whole, on a tablet too: the table does not hide it to the right.
  await expect(page.getByText("US$ 21.24")).toBeInViewport({ ratio: 1 });
  await pickBranch(page, "Norte");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("F001-900");
  await pickBranch(page, "Todas las sucursales");
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).filter({ hasText: "F001-900" })).toContainText("Norte");
  await page.getByRole("link", { name: "Factura F001-123" }).click();
  await expect(heading(page, "Factura F001-123")).toBeVisible();
  await expect(page.getByText(display(dayAgo(-25)))).toBeVisible();
  await page.getByRole("link", { name: "Importadora Prueba S.A." }).click();
  await expect(heading(page, "Importadora Prueba S.A.")).toBeVisible();
});

test("finds by document, supplier, state, currency and date", async ({ page, tenant }) => {
  await bought(tenant);
  await page.goto("/purchases");
  await expect(rows(page)).toHaveCount(3);
  const search = page.getByRole("searchbox");
  await search.fill("f001-00123");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("F001-123");
  await search.fill("E001-123");
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await search.fill("ñandú");
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await expect(rows(page)).toHaveCount(3);

  const supplier = page.getByLabel("Proveedor", { exact: true });
  await supplier.click();
  await page.keyboard.type("fabrica");
  await expect(page.getByRole("option")).toHaveText(/Fábrica de Clavos E\.I\.R\.L\.20999999035/);
  await page.keyboard.press("Enter");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("E001-77");
  // The address only has its id.
  await page.reload();
  await expect(supplier).toHaveValue("Fábrica de Clavos E.I.R.L.");
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await expect(supplier).toHaveValue("");
  await expect(rows(page)).toHaveCount(3);

  await page.getByLabel("Moneda").selectOption({ label: "Dólares" });
  await expect(rows(page)).toHaveCount(1);
  await page.getByLabel("Moneda").selectOption({ label: "Todo" });
  await page.getByLabel("Estado").selectOption({ label: "Borrador" });
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("sin número");
  await page.getByLabel("Estado").selectOption({ label: "Todo" });
  await page.getByLabel("Desde").fill(display(dayAgo(3)));
  await page.keyboard.press("Enter");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("E001-77");
});

test("a supplier that is not in the list is not taken as a filter", async ({ page, tenant }) => {
  await bought(tenant);
  await page.goto("/purchases");
  const supplier = page.getByLabel("Proveedor", { exact: true });
  await supplier.click();
  await page.keyboard.type("nadie");
  await expect(page.getByText("Ningún proveedor coincide.")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Elige una opción de la lista.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(supplier).toHaveValue("");
  // The rest of the page is hidden from roles while the list is open.
  await expect(rows(page)).toHaveCount(3);
  // An answer that is late never offers what matched before.
  await page.route("**/parties/search", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.continue();
  });
  await page.keyboard.type("importadora");
  await expect(page.getByRole("option")).toHaveCount(1);
  await supplier.fill("fabrica");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("option")).toHaveText(/Fábrica/);
  await page.keyboard.press("Enter");
  await expect(rows(page)).toHaveCount(1);

  // Other text, left without choosing: the box says again what the list is filtered by.
  await supplier.fill("importadora");
  await expect(page.getByRole("option")).toHaveText(/Importadora/);
  await page.getByText("Lo que compras a tus proveedores.").click();
  await expect(supplier).toHaveValue("Fábrica de Clavos E.I.R.L.");
  await expect(rows(page)).toHaveCount(1);
});

test("Enter takes the first supplier when nothing is highlighted", async ({ page, tenant }) => {
  await bought(tenant);
  await page.goto("/purchases");
  const supplier = page.getByLabel("Proveedor", { exact: true });
  await supplier.click();
  await page.keyboard.type("prueba");
  const option = page.getByRole("option");
  await expect(option).toHaveText(/Importadora/);
  await option.hover();
  await page.mouse.move(1, 1);
  await page.keyboard.press("Enter");
  await expect(supplier).toHaveValue("Importadora Prueba S.A.");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("F001-123");
});

test("exports everything of the document to Excel", async ({ page, tenant }) => {
  await bought(tenant);
  await page.goto("/purchases");
  await pickBranch(page, "Todas las sucursales");
  await expect(rows(page)).toHaveCount(4);
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar a Excel" }).click();
  const file = await downloading;
  const parts = unzipSync(await readFile(await file.path()));
  const sheet = strFromU8(parts["xl/worksheets/sheet1.xml"] as Uint8Array);
  for (const text of [
    "Sucursal",
    "Norte",
    "E001",
    "Fábrica de Clavos E.I.R.L.",
    "20999999035",
    "Dólares",
    "Borrador",
  ]) {
    expect(sheet).toContain(text);
  }
  // Base, IGV, total and exchange rate, as numbers.
  for (const number of ["18.00", "3.24", "21.24"]) expect(sheet).toContain(`<v>${number}</v>`);
  expect(sheet).toMatch(/<v>3\.50*<\/v>/);
});

test("shows a purchase in dollars with its discount and what it really cost", async ({ page, tenant }) => {
  const { dollars } = await bought(tenant);
  await page.goto(`/purchases/${dollars.id}`);
  await expect(heading(page, "Factura E001-77")).toBeVisible();
  const text = plain(await page.getByRole("main").textContent());
  expect(text).toMatch(/Dólares, a S\/ 3\.50* por dólar/);
  // 2.00 and its IGV.
  expect(text).toContain("US$ 2.36");
  // (20 - 2) / 10 x 3.5 x 1.18
  expect(text).toContain("S/ 7.434");
  expect(text).toContain("Descuento- US$ 2.36");
  expect(text).toContain("IGV incluido (18%)US$ 3.24");
  expect(text).toContain("Valor sin IGVUS$ 18.00");
  expect(text).toContain("TotalUS$ 21.24");
  expect(text).toContain("Por pagarUS$ 21.24");
  await expect(page.getByRole("main")).toContainText("· Centro, ");
});

test("says when a purchase is a draft, void or deleted", async ({ page, tenant }) => {
  const { draft, soles } = await bought(tenant);
  await page.goto(`/purchases/${draft.id}`);
  await expect(page.getByText("Todavía no ingresó stock ni generó una deuda.")).toBeVisible();
  await tenant.write("DELETE", `/api/v1/purchases/${draft.id}`);
  await page.reload();
  await expect(page.getByText("Este borrador está eliminado")).toBeVisible();
  await tenant.write("POST", `/api/v1/purchases/${soles.id}/void`, { reason: "Mal digitada" });
  await page.goto(`/purchases/${soles.id}`);
  await expect(page.getByText("Esta compra está anulada")).toBeVisible();
  await expect(page.getByText("Mal digitada")).toBeVisible();
  await expect(page.getByRole("term").filter({ hasText: "Por pagar" })).toHaveCount(0);
  await page.goto("/purchases/no-existe");
  await expect(page.getByText("No encontramos esta compra")).toBeVisible();
});

test("the warehouse sees them; sellers do not, nor does another business", async ({ page, tenant }) => {
  const { soles } = await bought(tenant);
  await tenant.signIn("warehouse");
  await page.goto("/purchases");
  await expect(rows(page).first()).toBeVisible();
  await tenant.signIn("sales");
  for (const path of ["/purchases", `/purchases/${soles.id}`]) {
    await page.goto(path);
    await expect(page.getByText("No tienes acceso a las compras")).toBeVisible();
  }
  await tenant.signInElsewhere();
  await page.goto(`/purchases/${soles.id}`);
  await expect(page.getByText("No encontramos esta compra")).toBeVisible();
});

test("shows a failure and recovers", async ({ page, tenant }) => {
  const { soles } = await bought(tenant);
  await page.route("**/api/v1/purchases*", (route) => route.abort());
  await page.goto("/purchases");
  await expect(page.getByText("No se pudo cargar la información")).toBeVisible();
  await page.unroute("**/api/v1/purchases*");
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(rows(page)).toHaveCount(3);
  await page.route(`**/api/v1/purchases/${soles.id}`, (route) => route.abort());
  await page.getByRole("link", { name: "Factura F001-123" }).click();
  await page.unroute(`**/api/v1/purchases/${soles.id}`);
  await expect(heading(page, "Factura F001-123")).toBeVisible();
});
