import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { formatLimaDateTime, toLimaDateString } from "@ticketya/shared";
import { strFromU8, unzipSync } from "fflate";
import { COMPANY, expect, test } from "./helpers";

const PATH = "/settings/audit-log";
const today = () => formatLimaDateTime(new Date()).slice(0, 10);
const rows = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");

/** Rows of registering the company: itself, its first branch and warehouse, five series and the IGV rate. */
const REGISTERED = 9;

/** The company and as many changes as asked, the last one named "Cambio <count>". */
async function changes(
  tenant: { write: (method: "POST" | "PATCH", path: string, data: unknown) => Promise<void> },
  count: number,
) {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  for (let i = 1; i <= count; i++) await tenant.write("PATCH", "/api/v1/company", { legalName: `Cambio ${i}` });
}

test("opens from the settings and shows each change", async ({ page, tenant }) => {
  await changes(tenant, 1);
  await page.goto("/settings");
  await page.getByRole("link", { name: "Historial de cambios" }).click();
  await expect(rows(page)).toHaveCount(REGISTERED + 1);
  await expect(rows(page).first()).toContainText("Cambió · Empresa");
  await expect(rows(page).first()).toContainText(`Razón social: ${COMPANY.legalName} → Cambio 1`);
  await rows(page).first().getByRole("button", { name: "Ver" }).click();
  const dialog = page.getByRole("dialog", { name: "Cambió · Empresa" });
  await expect(dialog.getByRole("row", { name: `Razón social ${COMPANY.legalName} Cambio 1` })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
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

test("searches, filters and keeps it all in the address", async ({ page, tenant }) => {
  await changes(tenant, 3);
  await page.goto(PATH);
  await expect(rows(page)).toHaveCount(REGISTERED + 3);
  const search = page.getByRole("searchbox");
  await search.pressSequentially("cambio 2");
  // The change to it, and the one that replaced it.
  await expect(rows(page)).toHaveCount(2);
  await page.reload();
  await expect(search).toHaveValue("cambio 2");
  await expect(rows(page)).toHaveCount(2);
  await search.fill("no existe");
  await search.press("Enter");
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await expect(rows(page)).toHaveCount(REGISTERED + 3);
  await expect(search).toHaveValue("");
  await page.getByLabel("Datos").selectOption("Empresa");
  await expect(page).toHaveURL(/\?entity=company$/);
  await expect(rows(page)).toHaveCount(4);
});

test("filters by day, typed in any usual way", async ({ page, tenant }) => {
  await changes(tenant, 1);
  await page.goto(PATH);
  const [day, month, year] = today().split("/") as [string, string, string];
  const from = page.getByLabel("Desde");
  await from.fill(`${Number(day)}-${Number(month)}-${year.slice(2)}`);
  await from.press("Tab");
  await expect(from).toHaveValue(today());
  await expect(page).toHaveURL(new RegExp(`from=${toLimaDateString(new Date())}`));
  await expect(rows(page)).toHaveCount(REGISTERED + 1);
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
  await page.route("**/api/v1/audit-log?*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    await route.continue();
  });
  await page.goto(PATH);
  const search = page.getByRole("searchbox");
  // Each letter arrives right after the previous ones were searched.
  await search.pressSequentially("cambio 2", { delay: 360 });
  await expect(search).toHaveValue("cambio 2");
  await expect(rows(page)).toHaveCount(1);
  // The menu goes to the list without filters, and its fields follow.
  await page.evaluate(() => window.history.pushState(null, "", window.location.pathname));
  await expect(search).toHaveValue("");
  await expect(rows(page)).toHaveCount(REGISTERED + 2);
  await page.goBack();
  await expect(search).toHaveValue("cambio 2");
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
  await changes(tenant, 120 - REGISTERED);
  await page.goto(PATH);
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
  const sheet = strFromU8(unzipSync(await readFile(await file.path()))["xl/worksheets/sheet1.xml"] ?? new Uint8Array());
  expect(sheet.match(/<row /g)).toHaveLength(121);
  expect(sheet).toContain("Razón social: Cambio 110 → Cambio 111");
  expect(sheet).toContain(`Razón social: ${COMPANY.legalName}`);

  // A search goes back to the first page.
  await page.getByRole("searchbox").fill("cambio 11");
  await expect(pages).toContainText("1 a 4 de 4");
  // An address of a page that no longer exists.
  await page.goto(`${PATH}?page=9`);
  await expect(pages).toContainText("Esta página ya no tiene filas.");
  await pages.getByRole("button", { name: "Anterior" }).click();
  await expect(pages).toContainText("101 a 120 de 120");
});

test("shows a failure and recovers, also in the export", async ({ page, tenant }) => {
  await changes(tenant, 1);
  await page.goto(PATH);
  await expect(rows(page)).toHaveCount(REGISTERED + 1);
  await page.route("**/api/v1/audit-log?*", (route) => route.abort());
  await page.getByRole("button", { name: "Exportar a Excel" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "No hay conexión con el servidor." })).toBeVisible();
  await page.getByLabel("Datos").selectOption("Empresa");
  const failure = page.getByRole("alert").filter({ hasText: "No se pudo cargar la información" });
  await expect(failure).toBeVisible();
  await page.unroute("**/api/v1/audit-log?*");
  await failure.getByRole("button", { name: "Reintentar" }).click();
  await expect(rows(page)).toHaveCount(2);
});
