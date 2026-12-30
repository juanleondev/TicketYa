import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { expect, type Tenant, test } from "./helpers";
import { openShop } from "./stock-data";

const rows = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
const pickBranch = (page: Page, label: string) => page.getByLabel("Sucursal", { exact: true }).selectOption({ label });

/** 1,012.5 nails between both branches, 3 tubes owed by Norte, and tape that never moved. */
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

async function exported(page: Page) {
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar a Excel" }).click();
  const download = await downloading;
  const files = unzipSync(await readFile(await download.path()));
  return { name: download.suggestedFilename(), sheet: strFromU8(files["xl/worksheets/sheet1.xml"] as Uint8Array) };
}

test("exports each warehouse in its own column, and only the chosen one", async ({ page, tenant }) => {
  await stocked(tenant);
  await page.goto("/inventory/stock");
  await pickBranch(page, "Todas las sucursales");
  const nail = rows(page).filter({ hasText: "Clavo" });
  await expect(nail).toContainText("1,012.5");
  const all = await exported(page);
  expect(all.name).toBe("stock todas las sucursales.xlsx");
  for (const text of [
    "Clavo de acero 2 pulgadas",
    "CLA-1",
    "Centro, ",
    "Norte, ",
    "1008.5000",
    "1012.5000",
    "-3.0000",
  ]) {
    expect(all.sheet).toContain(text);
  }
  await page.getByLabel("Almacén", { exact: true }).selectOption({ index: 2 });
  await expect(nail).not.toContainText("1,012.5");
  const north = await exported(page);
  expect(north.sheet).toContain("Norte, ");
  expect(north.sheet).not.toContain("Centro, ");
});

test("removing the filters removes the warehouse of another branch too", async ({ page, tenant }) => {
  await stocked(tenant);
  await page.goto("/inventory/stock");
  await pickBranch(page, "Todas las sucursales");
  await page.getByLabel("Almacén", { exact: true }).selectOption({ index: 2 });
  await expect(page).toHaveURL(/warehouseId=/);
  await pickBranch(page, "Centro");
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await pickBranch(page, "Todas las sucursales");
  await expect(rows(page).filter({ hasText: "Clavo" })).toContainText("1,012.5");
});

test("names a warehouse opened with the screen on", async ({ page, tenant }) => {
  const { center, add, move } = await stocked(tenant);
  await page.goto("/inventory/stock");
  await expect(rows(page)).toHaveCount(3);
  const data = { branchId: center.id, name: "Patio" };
  const { warehouse } = await tenant.write<{ warehouse: { id: string } }>("POST", "/api/v1/warehouses", data);
  await move(await add("Varilla"), warehouse.id, "purchase", "500");
  await page.getByRole("searchbox").fill("varilla");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).getByRole("listitem")).toHaveText("Patio500");
  expect((await exported(page)).sheet).toContain("Patio");
});

test("a seller sees only their branch", async ({ page, tenant }) => {
  const { north } = await stocked(tenant);
  await tenant.signInAt([north.id], "sales");
  await page.goto("/inventory/stock");
  await expect(rows(page).filter({ hasText: "Tubo" })).toContainText("-3");
  await expect(page.getByRole("option", { name: "Todas las sucursales" })).toHaveCount(0);
});

test("without a company or a branch it says what is missing", async ({ page, tenant }) => {
  await page.goto("/inventory/stock");
  await expect(page.getByText("Primero registra los datos de tu empresa")).toBeVisible();
  await openShop(tenant);
  await tenant.signInAt([], "sales");
  await page.reload();
  await expect(page.getByRole("main").getByText("No tienes una sucursal asignada.")).toBeVisible();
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

test.describe("kardex", () => {
  /** 10 tubes in Centro, a sale of 3 in Norte, and a boleta of 2 in Centro. */
  async function moved(tenant: Tenant) {
    const shop = await openShop(tenant);
    const tube = await shop.add("Tubo PVC", { sku: "TUB-1" });
    await shop.move(tube, shop.center.warehouseId, "purchase", "10");
    await shop.move(tube, shop.north.warehouseId, "sale", "3");
    const lines = [{ productId: tube, quantity: "2", unitPrice: "12.50" }];
    await tenant.write("POST", "/api/v1/sales-documents", {
      branchId: shop.center.id,
      type: "boleta",
      lines,
      payment: { condition: "cash", payments: [{ method: "cash" }] },
    });
    return { ...shop, tube };
  }

  test("goes from the balance to the documents that explain it", async ({ page, tenant }) => {
    await moved(tenant);
    await page.goto("/inventory/stock");
    await page.getByRole("link", { name: "Tubo PVC" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Tubo PVC" })).toBeVisible();
    const now = page.getByRole("region", { name: "Lo que hay ahora" });
    await expect(now).toContainText("Hay en total5");
    await expect(now.getByRole("listitem")).toHaveText([/^Centro, .*8$/, /^Norte, .*-3$/]);
    // Only the branch they work in, until they ask for all.
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).nth(0)).toContainText(/Venta.*Boleta B\d{3}-1.*-28/);
    await expect(rows(page).nth(1)).toContainText(/Compra.*\+1010/);
    await pickBranch(page, "Todas las sucursales");
    await expect(rows(page)).toHaveCount(3);
    await page.getByLabel("Almacén", { exact: true }).selectOption({ index: 2 });
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText(/Venta.*-3-3/);
    await page.getByRole("link", { name: "Stock" }).first().click();
    await expect(page).toHaveURL(/\/inventory\/stock$/);
  });

  test("the quantities at the top follow the movements", async ({ page, tenant }) => {
    const { tube, center, move } = await moved(tenant);
    await page.goto(`/inventory/stock/${tube}`);
    await expect(rows(page)).toHaveCount(2);
    const { warehouse } = await tenant.write<{ warehouse: { id: string } }>("POST", "/api/v1/warehouses", {
      branchId: center.id,
      name: "Patio",
    });
    await move(tube, warehouse.id, "purchase", "500");
    // Before the list knows about it, the file names the new warehouse.
    expect((await exported(page)).sheet).toContain("Patio");
    await expect(page.getByRole("region", { name: "Lo que hay ahora" })).toContainText("Patio500");
  });

  test("exports what came in, what went out and what was left", async ({ page, tenant }) => {
    const { tube } = await moved(tenant);
    await page.goto(`/inventory/stock/${tube}`);
    await expect(rows(page)).toHaveCount(2);
    const { name, sheet } = await exported(page);
    expect(name).toMatch(/^kardex \d{6}\.xlsx$/);
    for (const text of ["Entrada", "Salida", "Quedó", "Costo unitario", "Boleta B", "10.0000", "2.0000", "8.0000"]) {
      expect(sheet).toContain(text);
    }
    await page.getByLabel("Hasta").fill("01/01/2026");
    await page.getByLabel("Hasta").press("Enter");
    await expect(page.getByText("No hay resultados")).toBeVisible();
  });

  test("a seller sees every quantity, but no cost and only the movements of their branch", async ({ page, tenant }) => {
    const { tube, north } = await moved(tenant);
    await tenant.signInAt([north.id], "sales");
    await page.goto(`/inventory/stock/${tube}`);
    await expect(page.getByRole("region", { name: "Lo que hay ahora" }).getByRole("listitem")).toHaveCount(2);
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByRole("columnheader", { name: "Cantidad" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Costo unitario" })).toHaveCount(0);
    expect((await exported(page)).sheet).not.toContain("Costo");
  });

  test("a product that never moved, and one that does not exist", async ({ page, tenant }) => {
    const { add } = await openShop(tenant);
    await page.goto(`/inventory/stock/${await add("Cinta")}`);
    await expect(page.getByText("Todavía no hay movimientos")).toBeVisible();
    for (const id of ["00000000-0000-4000-8000-000000000000", "otro", "movements"]) {
      await page.goto(`/inventory/stock/${id}`);
      await expect(page.getByText("No encontramos este producto")).toBeVisible();
    }
  });
});
