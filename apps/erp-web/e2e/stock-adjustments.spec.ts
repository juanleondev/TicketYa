import type { Page } from "@playwright/test";
import { comeBack, expect, leaveUnsaved, type Tenant, test } from "./helpers";
import { openShop } from "./stock-data";

const PATH = "/inventory/adjustments";
const search = (page: Page) => page.getByRole("combobox", { name: "Agregar producto" });
const line = (page: Page, name: string) => page.getByRole("listitem", { name, exact: true });
const quantity = (page: Page, name: string) => page.getByLabel(`${name}: cantidad`);
const save = (page: Page) => page.getByRole("button", { name: "Guardar ajuste" }).click();

async function pick(page: Page, text: string, name: string) {
  await search(page).pressSequentially(text);
  await page.getByRole("option", { name }).click();
}

async function stocked(tenant: Tenant) {
  const shop = await openShop(tenant);
  const nail = await shop.add("Clavo de acero", { sku: "CLA-1" });
  const tube = await shop.add("Tubo PVC");
  await shop.move(nail, shop.center.warehouseId, "purchase", "100");
  await shop.move(nail, shop.north.warehouseId, "purchase", "7");
  const stockOf = async (id: string, warehouseId: string) => {
    const { warehouses } = await tenant.read<{ warehouses: { warehouseId: string; quantity: string }[] }>(
      `/api/v1/stock/${id}`,
    );
    return warehouses.find((row) => row.warehouseId === warehouseId)?.quantity;
  };
  return { ...shop, nail, tube, stockOf };
}

test("adjusts the stock with a reason, and corrects a mistake with the opposite one", async ({ page, tenant }) => {
  const { nail, tube, center, stockOf } = await stocked(tenant);
  await page.goto("/inventory/stock");
  await page.getByRole("link", { name: "Ajustes" }).click();
  await expect(page.getByText("Todavía no hay ajustes en Centro")).toBeVisible();
  await page.getByRole("link", { name: "Nuevo ajuste" }).click();

  await pick(page, "clavo", "Clavo de acero");
  await expect(quantity(page, "Clavo de acero")).toBeFocused();
  await page.keyboard.type("8");
  await expect(line(page, "Clavo de acero")).toContainText("Hay 100");
  await expect(line(page, "Clavo de acero")).toContainText("Quedará en 92");
  // Enter goes back to the search instead of saving.
  await page.keyboard.press("Enter");
  await expect(search(page)).toBeFocused();
  await pick(page, "tubo", "Tubo PVC");
  await page.keyboard.type("2.5");
  await page.getByLabel("Tubo PVC: sale o entra").selectOption({ label: "Entra" });
  await expect(line(page, "Tubo PVC")).toContainText("Quedará en 2.5");
  await page.getByLabel("Motivo").fill("Se oxidó una caja");
  await save(page);

  await expect(page.getByRole("heading", { name: "Ajuste 1" })).toBeVisible();
  await expect(page.getByRole("row", { name: /Clavo de acero/ })).toContainText("-8");
  await expect(page.getByRole("row", { name: /Tubo PVC/ })).toContainText("+2.5");
  expect(await stockOf(nail, center.warehouseId)).toBe("92.0000");
  expect(await stockOf(tube, center.warehouseId)).toBe("2.5000");

  await page.getByRole("link", { name: "Corregir con otro ajuste" }).click();
  await expect(page.getByLabel("Motivo")).toHaveValue("Corrige el ajuste 1");
  await expect(line(page, "Clavo de acero")).toContainText("Quedará en 100");
  await page.getByRole("button", { name: "Quitar Tubo PVC" }).click();
  await save(page);
  await expect(page.getByRole("heading", { name: "Ajuste 2" })).toBeVisible();
  expect(await stockOf(nail, center.warehouseId)).toBe("100.0000");
  expect(await stockOf(tube, center.warehouseId)).toBe("2.5000");

  // The kardex of the product says which adjustment moved it.
  await page.getByRole("link", { name: "Clavo de acero" }).click();
  await expect(page.getByRole("row", { name: /Ajuste 1/ })).toContainText("-8");
  await page.getByRole("navigation", { name: "Inventario" }).getByRole("link", { name: "Ajustes" }).click();
  await expect(page.getByRole("row", { name: /Corrige el ajuste 1/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /Se oxidó una caja/ })).toBeVisible();
});

test("says what is missing, and asks before losing what was typed", async ({ page, tenant }) => {
  await stocked(tenant);
  await page.goto(`${PATH}/new`);
  await save(page);
  await expect(page.getByText("Escribe por qué cambia el stock.")).toBeVisible();
  await expect(page.getByText("Agrega al menos un producto.")).toBeVisible();
  await page.getByLabel("Motivo").fill("Conté mal");
  await pick(page, "CLA-1", "Clavo de acero");
  await page.keyboard.type("0");
  await save(page);
  await expect(page.getByText("Escribe una cantidad mayor que cero, con punto y hasta 4 decimales.")).toBeVisible();
  await expect(quantity(page, "Clavo de acero")).toBeFocused();
  // The same product again goes to its line.
  await pick(page, "clavo", "Clavo de acero");
  await expect(page.getByRole("list", { name: "Productos del ajuste" }).getByRole("listitem")).toHaveCount(1);
  await page.getByRole("link", { name: "Stock", exact: true }).click();
  await leaveUnsaved(page);
  await expect(page.getByRole("heading", { name: "Stock", exact: true })).toBeVisible();
  expect(await tenant.read<{ total: number }>("/api/v1/stock-adjustments")).toMatchObject({ total: 0 });
});

test("sends it once when the answer is lost, whatever changes in between", async ({ page, tenant }) => {
  const { nail, center, stockOf } = await stocked(tenant);
  await page.goto(`${PATH}/new`);
  await pick(page, "clavo", "Clavo de acero");
  await page.keyboard.type("8");
  await page.getByLabel("Motivo").fill("Rotura");
  let lose = true;
  await page.route("**/api/v1/stock-adjustments", async (route) => {
    if (!lose || route.request().method() !== "POST") return route.fallback();
    lose = false;
    await route.fetch();
    await route.abort();
  });
  await save(page);
  await expect(page.getByText("No hay conexión con el servidor.")).toBeVisible();
  await quantity(page, "Clavo de acero").fill("9");
  await save(page);
  await expect(page.getByText("El ajuste ya se registró con lo que escribiste antes.")).toBeVisible();
  await quantity(page, "Clavo de acero").fill("8");
  await save(page);
  await expect(page.getByRole("heading", { name: "Ajuste 1" })).toBeVisible();
  expect(await stockOf(nail, center.warehouseId)).toBe("92.0000");
});

test("keeps each branch apart, and lets only the owner and the warehouse adjust", async ({ page, tenant }) => {
  const { nail, center, north } = await stocked(tenant);
  const adjust = (warehouseId: string, reason: string) =>
    tenant.write<{ adjustment: { id: string } }>("POST", "/api/v1/stock-adjustments", {
      warehouseId,
      reason,
      lines: [{ productId: nail, quantity: "-1" }],
    });
  await adjust(center.warehouseId, "Rotura en Centro");
  const { adjustment } = await adjust(north.warehouseId, "Rotura en Norte");
  await page.goto(PATH);
  await expect(page.getByRole("row", { name: /Rotura en Centro/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /Rotura en Norte/ })).toBeHidden();
  await page.getByLabel("Sucursal", { exact: true }).selectOption({ label: "Todas las sucursales" });
  const ofNorth = page.getByRole("row", { name: /Rotura en Norte/ });
  await expect(ofNorth.getByRole("cell", { name: "Norte", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Nuevo ajuste" })).toBeHidden();
  // The opposite of one of another branch would move the stock of this one.
  await page.getByLabel("Sucursal", { exact: true }).selectOption({ label: "Centro" });
  await page.goto(`${PATH}/new?from=${adjustment.id}`);
  await expect(page.getByText("Ese ajuste es de otra sucursal")).toBeVisible();

  await tenant.signInAt([center.id], "sales");
  await page.goto(PATH);
  await expect(page.getByRole("row", { name: /Rotura en Centro/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Nuevo ajuste" })).toBeHidden();
  await page.goto(`${PATH}/new`);
  await expect(page.getByText("No puedes ajustar el stock")).toBeVisible();
  await page.goto(`${PATH}/${adjustment.id}`);
  await expect(page.getByText("No encontramos este ajuste")).toBeVisible();
});

test("scans one code after another, and keeps what was written on changing the branch", async ({ page, tenant }) => {
  const { nail, tube } = await stocked(tenant);
  for (const [id, barcode] of [
    [nail, "7750000000017"],
    [tube, "7750000000024"],
  ]) {
    await tenant.write("PATCH", `/api/v1/products/${id}`, { barcode });
  }
  await page.goto(`${PATH}/new`);
  await search(page).click();
  for (const [code, name, count] of [
    ["7750000000017", "Clavo de acero", "1"],
    ["7750000000024", "Tubo PVC", "1"],
    ["7750000000017", "Clavo de acero", "2"],
  ] as const) {
    await page.keyboard.type(code);
    await page.keyboard.press("Enter");
    await expect(quantity(page, name)).toHaveValue(count);
    await expect(search(page)).toBeFocused();
  }
  const branch = page.getByLabel("Sucursal", { exact: true });
  await branch.selectOption({ label: "Todas las sucursales" });
  await expect(page.getByText("No puedes ajustar aquí")).toBeVisible();
  await branch.selectOption({ label: "Norte" });
  // 7 there, instead of 100.
  await expect(line(page, "Clavo de acero")).toContainText("Hay 7");
  await expect(quantity(page, "Clavo de acero")).toHaveValue("2");
});

test("says that the chosen warehouse was closed, instead of moving the stock of another", async ({ page, tenant }) => {
  const { center } = await stocked(tenant);
  const { warehouse } = await tenant.write<{ warehouse: { id: string } }>("POST", "/api/v1/warehouses", {
    branchId: center.id,
    name: "Patio",
  });
  await page.clock.install();
  await page.goto(`${PATH}/new`);
  await page.getByLabel("Almacén").selectOption({ label: "Patio" });
  await pick(page, "tubo", "Tubo PVC");
  await page.keyboard.type("5");
  await page.getByLabel("Motivo").fill("Apareció");
  await tenant.write("PATCH", `/api/v1/warehouses/${warehouse.id}`, { active: false });
  await comeBack(page);
  await expect(page.getByText("El almacén que tenías se cerró. Elige otro.")).toBeVisible();
  await save(page);
  await expect(page.getByLabel("Almacén")).toBeFocused();
  expect(await tenant.read<{ total: number }>("/api/v1/stock-adjustments")).toMatchObject({ total: 0 });
});
