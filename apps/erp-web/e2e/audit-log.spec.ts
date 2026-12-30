import { readFile } from "node:fs/promises";
import type { Download, Page } from "@playwright/test";
import { formatLimaDateTime, toLimaDateString } from "@ticketya/shared";
import { strFromU8, unzipSync } from "fflate";
import { COMPANY, expect, type Tenant, test } from "./helpers";

const PATH = "/settings/audit-log";
/** Registering the company also creates its first branch, warehouse and series. */
const COMPANY_ONLY = `${PATH}?entity=company`;
const REQUEST = "**/api/v1/audit-log/search";
const today = () => formatLimaDateTime(new Date()).slice(0, 10);
const rows = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");

async function sheetOf(file: Download): Promise<string> {
  return strFromU8(unzipSync(await readFile(await file.path()))["xl/worksheets/sheet1.xml"] ?? new Uint8Array());
}

/** The company and as many changes as asked, the last one named "Cambio <count>". */
async function changes(tenant: Tenant, count: number) {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  for (let i = 1; i <= count; i++) await tenant.write("PATCH", "/api/v1/company", { legalName: `Cambio ${i}` });
}

test("opens from the settings and shows each change", async ({ page, tenant }) => {
  await changes(tenant, 1);
  await page.goto("/settings");
  await page.getByRole("link", { name: "Historial de cambios" }).click();
  await expect(rows(page).first()).toContainText("Cambió · Empresa");
  await expect(rows(page).first()).toContainText(`Razón social: ${COMPANY.legalName} → Cambio 1`);
  await rows(page).first().getByRole("button", { name: "Ver" }).click();
  const dialog = page.getByRole("dialog", { name: "Cambió · Empresa" });
  await expect(dialog.getByRole("row", { name: `Razón social ${COMPANY.legalName} Cambio 1` })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("names the branch and the state of a sale", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  const { branch } = await tenant.write<{ branch: { id: string } }>("POST", "/api/v1/branches", {
    name: "Norte",
    establishmentCode: "0001",
  });
  await tenant.write("POST", "/api/v1/sales-documents", {
    branchId: branch.id,
    type: "boleta",
    lines: [{ description: "Servicio", quantity: "1", unitPrice: "5" }],
    payment: { condition: "cash", payments: [{ method: "cash" }] },
  });
  await page.goto(`${PATH}?entity=sales_document`);
  // The first thing that happened to it: SUNAT may have answered since.
  await expect(rows(page).last()).toContainText("Sucursal: Norte");
  await expect(rows(page).last()).toContainText("Estado: Por enviar a SUNAT");
  await expect(rows(page).last()).toContainText("Forma de pago: Al contado");
});

test("names what a product points to", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  const { units } = await tenant.read<{ units: { id: string; name: string }[] }>("/api/v1/units");
  const { brand } = await tenant.write<{ brand: { id: string } }>("POST", "/api/v1/brands", { name: "Andina" });
  const { product } = await tenant.write<{ product: { id: string } }>("POST", "/api/v1/products", {
    name: "Faja",
    unitId: units.find(({ name }) => name === "Unidad")?.id,
    brandId: brand.id,
  });
  await tenant.write("PATCH", `/api/v1/products/${product.id}`, { brandId: null, igvType: "exempt" });
  await tenant.write("DELETE", `/api/v1/brands/${brand.id}`);
  await page.goto(`${PATH}?entity=product`);
  await expect(rows(page).first()).toContainText("Marca: Andina → —");
  await expect(rows(page).first()).toContainText("Tipo de IGV: Gravado → Exonerado");
  await rows(page).last().getByRole("button", { name: "Ver" }).click();
  const dialog = page.getByRole("dialog", { name: "Registró · Producto" });
  await expect(dialog.getByRole("row", { name: "Unidad — Unidad" })).toBeVisible();
  await expect(dialog.getByRole("row", { name: "Código interno — 000001" })).toBeVisible();
});

test("says what was deleted", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  const { rate } = await tenant.write<{ rate: { id: string } }>("POST", "/api/v1/igv-rates", {
    validFrom: "2099-01-01",
    percentage: "10.50",
  });
  await tenant.write("DELETE", `/api/v1/igv-rates/${rate.id}`);
  await page.goto(`${PATH}?entity=igv_rate`);
  await expect(rows(page).first()).toContainText("Eliminó · IGV");
  await expect(rows(page).first()).toContainText("Porcentaje: 10.50");
  await rows(page).first().getByRole("button", { name: "Ver" }).click();
  await expect(page.getByRole("dialog").getByRole("row", { name: "Porcentaje 10.50 —" })).toBeVisible();
});

test("says when there is nothing yet", async ({ page, tenant }) => {
  await tenant.signIn("owner");
  await page.goto(PATH);
  await expect(page.getByText("Todavía no hay cambios")).toBeVisible();
  await expect(page.getByRole("button", { name: "Exportar a Excel" })).toBeDisabled();
});

test("only the owner gets in", async ({ page, tenant }) => {
  await tenant.signIn("accountant");
  await page.goto("/settings");
  await expect(page.getByRole("link", { name: "Empresa" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Historial de cambios" })).toHaveCount(0);
  await page.goto(PATH);
  await expect(page.getByRole("alert").filter({ hasText: "No tienes permiso para hacer esto." })).toBeVisible();
});

test("keeps the filters in the address, but never the search", async ({ page, tenant }) => {
  await changes(tenant, 3);
  const urls: string[] = [];
  page.on("request", (request) => urls.push(request.url()));
  await page.goto(PATH);
  await page.getByLabel("Datos").selectOption("Empresa");
  await expect(page).toHaveURL(/\?entity=company$/);
  await expect(rows(page)).toHaveCount(4);
  const search = page.getByRole("searchbox");
  await search.pressSequentially("cambio 2");
  // The change to it, and the one that replaced it.
  await expect(rows(page)).toHaveCount(2);
  await search.fill("no existe");
  await search.press("Enter");
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await page.reload();
  await expect(rows(page)).toHaveCount(4);
  await expect(page.getByLabel("Datos")).toHaveValue("company");
  expect(urls.filter((url) => /cambio|existe/.test(url))).toEqual([]);
  // Only a search, which is not in the address.
  await page.goto(PATH);
  await search.fill("cambio 2");
  await expect(rows(page)).toHaveCount(2);
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await expect(search).toHaveValue("");
  await expect(rows(page).nth(3)).toBeVisible();
});

test("filters by day, typed in any usual way", async ({ page, tenant }) => {
  await changes(tenant, 1);
  await page.goto(COMPANY_ONLY);
  const [day, month, year] = today().split("/") as [string, string, string];
  const from = page.getByLabel("Desde");
  await from.fill(`${Number(day)}-${Number(month)}-${year.slice(2)}`);
  await from.press("Tab");
  await expect(from).toHaveValue(today());
  await expect(page).toHaveURL(new RegExp(`from=${toLimaDateString(new Date())}`));
  await expect(rows(page)).toHaveCount(2);
  // Not a date: said, and not applied.
  const to = page.getByLabel("Hasta");
  await to.fill("31/2/2026");
  await to.press("Enter");
  await expect(page.getByText("Usa dd/mm/aaaa")).toBeVisible();
  await expect(page).not.toHaveURL(/to=/);
  await to.fill("1/1/2020");
  await to.press("Enter");
  await expect(page.getByText("Revisa las fechas")).toBeVisible();
  await from.fill("");
  await from.press("Enter");
  await expect(page.getByText("No hay resultados")).toBeVisible();
});

test("keeps the letters typed while the list is loading", async ({ page, tenant }) => {
  await changes(tenant, 2);
  await page.route(REQUEST, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    await route.continue();
  });
  await page.goto(COMPANY_ONLY);
  const search = page.getByRole("searchbox");
  // Each letter arrives right after the previous ones were searched.
  await search.pressSequentially("cambio 2", { delay: 360 });
  await expect(search).toHaveValue("cambio 2");
  await expect(rows(page)).toHaveCount(1);
  // A link to the list without filters: its fields follow, also on the way back.
  await page.evaluate(() => window.history.pushState(null, "", window.location.pathname));
  await expect(search).toHaveValue("");
  await expect(page.getByLabel("Datos")).toHaveValue("");
  await page.goBack();
  await expect(page.getByLabel("Datos")).toHaveValue("company");
  await expect(rows(page)).toHaveCount(3);
});

test("a click right after typing uses what was typed", async ({ page, tenant }) => {
  await changes(tenant, 60);
  await page.goto(COMPANY_ONLY);
  await expect(rows(page)).toHaveCount(50);
  await page.getByRole("searchbox").fill("cambio 60");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar a Excel" }).click({ delay: 80 });
  expect((await sheetOf(await download)).match(/<row /g)).toHaveLength(2);
});

test("shows that it is loading after an empty search", async ({ page, tenant }) => {
  await changes(tenant, 1);
  await page.goto(`${PATH}?entity=product`);
  await expect(page.getByText("No hay resultados")).toBeVisible();
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(REQUEST, async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await expect(page.getByRole("status", { name: "Cargando" })).toBeVisible();
  await expect(page.getByText("Todavía no hay cambios")).toHaveCount(0);
  answer();
  await expect(rows(page).first()).toBeVisible();
});

test("Quitar filtros also clears what was not applied", async ({ page, tenant }) => {
  await changes(tenant, 1);
  await page.goto(`${PATH}?entity=company`);
  const from = page.getByLabel("Desde");
  await from.fill("31/2/2026");
  await from.press("Tab");
  await expect(page.getByText("Usa dd/mm/aaaa")).toBeVisible();
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await expect(from).toHaveValue("");
  await expect(page.getByText("Usa dd/mm/aaaa")).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${PATH}$`));
});

test("pages and exports every row, not only the page", async ({ page, tenant }) => {
  await changes(tenant, 119);
  await page.goto(COMPANY_ONLY);
  const pages = page.getByRole("navigation", { name: "Páginas" });
  await expect(pages).toContainText("1 a 50 de 120");
  await expect(pages.getByRole("button", { name: "Anterior" })).toBeDisabled();
  await pages.getByRole("button", { name: "Siguiente" }).click();
  await expect(pages).toContainText("51 a 100 de 120");
  await pages.getByRole("button", { name: "Siguiente" }).click();
  await expect(pages).toContainText("101 a 120 de 120");
  await expect(rows(page)).toHaveCount(20);
  await expect(pages.getByRole("button", { name: "Siguiente" })).toBeDisabled();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar a Excel" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("historial-de-cambios.xlsx");
  const sheet = await sheetOf(file);
  expect(sheet.match(/<row /g)).toHaveLength(121);
  expect(sheet).toContain("Razón social: Cambio 118 → Cambio 119");
  expect(sheet).toContain(`Razón social: ${COMPANY.legalName}`);

  // A search goes back to the first page.
  await page.getByRole("searchbox").fill("cambio 11");
  await expect(pages).toContainText("1 a 12 de 12");
  // An address of a page that no longer exists.
  await page.goto(`${COMPANY_ONLY}&page=9`);
  await expect(pages).toContainText("Esta página ya no tiene filas.");
  await pages.getByRole("button", { name: "Anterior" }).click();
  await expect(pages).toContainText("101 a 120 de 120");
});

test("shows a failure and recovers, also in the export", async ({ page, tenant }) => {
  await changes(tenant, 1);
  await page.goto(`${PATH}?entity=company`);
  await expect(rows(page)).toHaveCount(2);
  await page.route(REQUEST, (route) => route.abort());
  await page.getByRole("button", { name: "Exportar a Excel" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "No hay conexión con el servidor." })).toBeVisible();
  await page.getByLabel("Datos").selectOption("Todo");
  const failure = page.getByRole("alert").filter({ hasText: "No se pudo cargar la información" });
  await expect(failure).toBeVisible();
  await page.unroute(REQUEST);
  await failure.getByRole("button", { name: "Reintentar" }).click();
  await expect(rows(page).first()).toBeVisible();
});
