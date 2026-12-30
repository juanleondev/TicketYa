import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { expect, type Tenant, test } from "./helpers";
import { openShop } from "./stock-data";

const rows = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
const pickBranch = (page: Page, label: string) => page.getByLabel("Sucursal", { exact: true }).selectOption({ label });

/** 12.5 nails between both branches, 3 tubes owed by Norte, and tape that never moved. */
async function stocked(tenant: Tenant) {
  const shop = await openShop(tenant);
  const nail = await shop.add("Clavo de acero 2 pulgadas", { sku: "CLA-1" });
  const tube = await shop.add("Tubo PVC");
  await shop.add("Cinta aislante");
  await shop.move(nail, shop.center.warehouseId, "purchase", "1008.5");
  await shop.move(nail, shop.north.warehouseId, "purchase", "4");
  await shop.move(tube, shop.center.warehouseId, "purchase", "10");
  await shop.move(tube, shop.north.warehouseId, "sale", "3");
  return shop;
}

test("shows what there is in the branch and, for the owner, in all of them", async ({ page, tenant }) => {
  await stocked(tenant);
  await page.goto("/sales");
  await page.getByRole("link", { name: "Inventario" }).click();
  await page.getByRole("link", { name: "Stock" }).click();
  await expect(rows(page)).toHaveCount(3);
  const nail = rows(page).filter({ hasText: "Clavo" });
  await expect(nail).toContainText("CLA-1");
  await expect(nail).toContainText("1,008.5");
  await pickBranch(page, "Norte");
  await expect(rows(page).filter({ hasText: "Tubo" })).toContainText("-3");
  await expect(nail).not.toContainText("1,008.5");
  await pickBranch(page, "Todas las sucursales");
  await expect(nail).toContainText("1,012.5");
  await expect(nail.getByRole("listitem")).toHaveText([/^Centro, .*1,008\.5$/, /^Norte, .*4$/]);
});

test("finds what is missing, below zero, or in a warehouse", async ({ page, tenant }) => {
  await stocked(tenant);
  await page.goto("/inventory/stock");
  await pickBranch(page, "Todas las sucursales");
  const level = page.getByLabel("Stock", { exact: true });
  // 7 in total, but 3 below zero in Norte.
  await level.selectOption({ label: "En negativo" });
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("Tubo PVC");
  await level.selectOption({ label: "Sin stock" });
  await expect(rows(page)).toContainText("Cinta aislante");
  await level.selectOption({ label: "Todo" });
  const warehouse = page.getByLabel("Almacén", { exact: true });
  await warehouse.selectOption({ index: 2 });
  const nail = rows(page).filter({ hasText: "Clavo" });
  await expect(nail.getByRole("listitem")).toHaveCount(1);
  await expect(nail).not.toContainText("1,008.5");
  // That warehouse is not in the other branch, so it stops filtering.
  await pickBranch(page, "Centro");
  await expect(nail).toContainText("1,008.5");
  await page.getByRole("searchbox").pressSequentially("cla-1");
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("searchbox").fill("nada de esto");
  await expect(page.getByText("No hay resultados")).toBeVisible();
});

test("exports each warehouse in its own column", async ({ page, tenant }) => {
  await stocked(tenant);
  await page.goto("/inventory/stock");
  await pickBranch(page, "Todas las sucursales");
  await expect(rows(page).filter({ hasText: "Clavo" })).toContainText("1,012.5");
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar a Excel" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("stock.xlsx");
  const sheet = strFromU8(unzipSync(await readFile(await download.path()))["xl/worksheets/sheet1.xml"] as Uint8Array);
  for (const text of [
    "Clavo de acero 2 pulgadas",
    "CLA-1",
    "Centro, ",
    "Norte, ",
    "1008.5000",
    "1012.5000",
    "-3.0000",
  ]) {
    expect(sheet).toContain(text);
  }
});

test("a seller sees only their branch", async ({ page, tenant }) => {
  const { north } = await stocked(tenant);
  await tenant.signInAt([north.id], "sales");
  await page.goto("/inventory/stock");
  await expect(rows(page).filter({ hasText: "Tubo" })).toContainText("-3");
  await expect(page.getByRole("option", { name: "Todas las sucursales" })).toHaveCount(0);
});

test("without products it says so, and a failure can be retried", async ({ page, tenant }) => {
  await openShop(tenant);
  await page.goto("/inventory/stock");
  await expect(page.getByText("Todavía no hay productos")).toBeVisible();
  await page.route("**/api/v1/stock?*", (route) => route.fulfill({ status: 503, json: { error: "Falló." } }));
  await page.reload();
  await expect(page.getByText("No se pudo cargar la información")).toBeVisible();
  await page.unroute("**/api/v1/stock?*");
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByText("Todavía no hay productos")).toBeVisible();
});
