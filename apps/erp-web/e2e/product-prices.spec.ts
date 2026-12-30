import type { Page } from "@playwright/test";
import { COMPANY, expect, type Tenant, test } from "./helpers";

const PATH = "/inventory/products/prices";
const API = "**/api/v1/products/prices";
const rows = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
const alert = (page: Page, text: string) => page.getByRole("alert").filter({ hasText: text });
const see = (page: Page) => page.getByRole("button", { name: "Ver los precios nuevos" }).click();
const change = (page: Page) => page.getByRole("button", { name: "Cambiar los precios" }).click();
const confirm = (page: Page) => page.getByRole("dialog").getByRole("button", { name: "Cambiar precios" }).click();

interface Row {
  id: string;
  name: string;
}

async function setUp(tenant: Tenant) {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  const { units } = (await tenant.read("/api/v1/units")) as { units: Row[] };
  const add = async (path: string, data: object) =>
    Object.values(await tenant.write<Record<string, Row>>("POST", `/api/v1/${path}`, data))[0] as Row;
  const family = await add("product-families", { name: "Pernería" });
  const group = await add("product-groups", { familyId: family.id, name: "Pernos" });
  const brand = await add("brands", { name: "Ñandú" });
  const supplier = await add("parties", {
    docType: "ruc",
    docNumber: "20999999027",
    name: "Importadora Prueba S.A.",
    isSupplier: true,
  });
  const product = (name: string, data: object = {}) => add("products", { name, unitId: units[0]?.id, ...data });
  const bolt = await product("Perno", { groupId: group.id, listPrice: "10.55", minPrice: "9", brandId: brand.id });
  const nut = await product("Tuerca", { familyId: family.id, listPrice: "2.50", supplierId: supplier.id });
  const agreed = await product("Arandela", { familyId: family.id });
  const hammer = await product("Martillo", { listPrice: "40" });
  const priceOf = async ({ id }: Row) => {
    const { product } = (await tenant.read(`/api/v1/products/${id}`)) as { product: Record<string, string | null> };
    return [product.listPrice, product.minPrice];
  };
  return { bolt, nut, agreed, hammer, product, priceOf };
}

test("raises the prices of a family, after seeing how each one ends", async ({ page, tenant }) => {
  const { bolt, nut, hammer, priceOf } = await setUp(tenant);
  await page.goto("/inventory/products");
  await page.getByRole("link", { name: "Cambiar precios" }).click();
  // The list has a filter with the same name.
  await expect(page).toHaveURL(new RegExp(`${PATH}$`));
  await page.getByLabel("Familia").selectOption("Pernería");
  await see(page);
  // The browser asks for the percentage before anything is sent.
  await expect(page.getByLabel("Porcentaje")).toBeFocused();
  await page.getByLabel("Porcentaje").fill("5");
  await page.getByLabel("Redondeo").selectOption("A 10 céntimos");
  await see(page);
  await expect(page.getByRole("heading", { name: "Precios nuevos de 2 productos" })).toBeVisible();
  await expect(rows(page).filter({ hasText: "Perno" })).toContainText(["S/ 10.55 → , ahora S/ 11.10"]);
  await expect(rows(page).filter({ hasText: "Perno" })).toContainText(["S/ 9.00 → , ahora S/ 9.50"]);
  await expect(rows(page).filter({ hasText: "Tuerca" })).toContainText(["S/ 2.50 → , ahora S/ 2.60"]);
  await expect(page.getByText("No cambian: 1 producto sin precio")).toBeVisible();
  expect(await priceOf(bolt)).toEqual(["10.55", "9.00"]);

  await change(page);
  await confirm(page);
  await expect(page.getByText("Listo: cambiaste los precios de 2 productos.")).toBeVisible();
  // Ready for another change, not to repeat this one.
  await expect(page.getByLabel("Porcentaje")).toHaveValue("");
  await expect(page.getByRole("table")).toHaveCount(0);
  expect(await Promise.all([bolt, nut, hammer].map(priceOf))).toEqual([
    ["11.10", "9.50"],
    ["2.60", null],
    ["40.00", null],
  ]);
  await page.getByRole("link", { name: "Productos", exact: true }).first().click();
  await expect(rows(page).filter({ hasText: "Perno" })).toContainText(["S/ 11.10"]);
});

test("chooses by group, brand, supplier and words", async ({ page, tenant }) => {
  await setUp(tenant);
  await page.goto(PATH);
  await page.getByLabel("Porcentaje").fill("10");
  const names = async (...expected: string[]) => {
    await see(page);
    await expect(rows(page)).toHaveCount(expected.length);
    for (const name of expected) await expect(rows(page).filter({ hasText: name })).toHaveCount(1);
  };
  await names("Perno", "Tuerca", "Martillo");
  await page.getByLabel("Familia").selectOption("Pernería");
  // What was on the screen was of the whole catalog.
  await expect(page.getByRole("table")).toHaveCount(0);
  await page.getByLabel("Grupo").selectOption("Pernos");
  await names("Perno");
  await page.getByLabel("Familia").selectOption("Todas");
  await page.getByLabel("Marca").selectOption("Ñandú");
  await names("Perno");
  await page.getByLabel("Marca").selectOption("Todas");
  await page.getByLabel("Código o descripción").fill("marti");
  await names("Martillo");
  await page.getByLabel("Código o descripción").fill("");
  await page.getByLabel("Proveedor habitual").fill("importadora");
  await page.getByRole("option", { name: "Importadora Prueba S.A." }).click();
  await names("Tuerca");
  await page.getByLabel("Código o descripción").fill("nada de esto");
  await see(page);
  await expect(page.getByText("Ningún producto cumple lo que elegiste")).toBeVisible();
});

test("says what cannot change, and changes nothing without a price", async ({ page, tenant }) => {
  const { product } = await setUp(tenant);
  await product("Clip", { listPrice: "0.30" });
  await page.goto(PATH);
  await page.getByLabel("Cambio", { exact: true }).selectOption("Bajar");
  await page.getByLabel("Porcentaje").fill("100");
  await see(page);
  await expect(alert(page, "Los precios se pueden bajar menos de 100%.")).toBeVisible();
  await page.getByLabel("Porcentaje").fill("1");
  await page.getByLabel("Redondeo").selectOption("Al sol");
  await page.getByLabel("Código o descripción").fill("clip");
  await see(page);
  await expect(page.getByRole("heading", { name: "Ningún precio cambia" })).toBeVisible();
  await expect(page.getByText("1 producto cuyo precio quedaría en 0 o demasiado alto (Clip)")).toBeVisible();
  await expect(page.getByRole("button", { name: "Cambiar los precios" })).toHaveCount(0);
});

test("a price that someone else changed meanwhile stops all of them", async ({ page, tenant }) => {
  const { bolt, nut, priceOf } = await setUp(tenant);
  await page.goto(PATH);
  await page.getByLabel("Porcentaje").fill("10");
  await see(page);
  await expect(rows(page)).toHaveCount(3);
  // Seeing them is not saving them.
  await page.getByRole("link", { name: "Productos", exact: true }).first().click();
  await expect(page.getByText("¿Sales sin guardar?")).toBeVisible();
  await page.getByRole("button", { name: "Seguir editando" }).click();
  await tenant.write("PATCH", `/api/v1/products/${nut.id}`, { listPrice: "3" });
  await change(page);
  await confirm(page);
  await expect(alert(page, 'El precio de "Tuerca" cambió.')).toBeVisible();
  expect(await priceOf(bolt)).toEqual(["10.55", "9.00"]);
  await page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).click();
  await see(page);
  await expect(rows(page).filter({ hasText: "Tuerca" })).toContainText(["S/ 3.00 → , ahora S/ 3.30"]);
  await change(page);
  await confirm(page);
  await expect(page.getByText("Listo: cambiaste los precios de 3 productos.")).toBeVisible();
  expect(await priceOf(nut)).toEqual(["3.30", null]);
});

test("after a lost answer, confirming again does not raise them twice", async ({ page, tenant }) => {
  const { bolt, priceOf } = await setUp(tenant);
  let tries = 0;
  await page.route(API, async (route) => {
    tries++;
    if (tries === 1) {
      await route.fetch();
      return route.abort();
    }
    // As when the first one is still being saved: it proves nothing.
    if (tries === 2) return route.fulfill({ status: 409, json: { error: "Otra operación está usando estos datos." } });
    return route.continue();
  });
  await page.goto(PATH);
  await page.getByLabel("Porcentaje").fill("10");
  await see(page);
  await change(page);
  await confirm(page);
  await expect(alert(page, "No hay conexión con el servidor.")).toBeVisible();
  // Closing the question does not let them start again from prices that may be the new ones.
  await page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).click();
  await expect(alert(page, "No sabemos si los precios se guardaron")).toBeVisible();
  await expect(page.getByLabel("Porcentaje")).toBeDisabled();
  await change(page);
  await confirm(page);
  await expect(alert(page, "Otra operación está usando estos datos.")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByRole("button", { name: "Ver los precios nuevos" })).toBeDisabled();
  await change(page);
  await confirm(page);
  await expect(page.getByText("Listo: cambiaste los precios de 3 productos.")).toBeVisible();
  expect(await priceOf(bolt)).toEqual(["11.61", "9.90"]);
});

test("warns about prices below the cost only to who sees it, and only some roles change them", async ({
  page,
  tenant,
}) => {
  await setUp(tenant);
  // Nothing in these tests buys, so the cost is added to what the API answers.
  await page.route(/\/api\/v1\/products\?/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const product of body.products ?? []) {
      if ("lastCostPen" in product && product.name === "Tuerca") product.lastCostPen = "2.0000000";
    }
    await route.fulfill({ response, json: body });
  });
  const preview = async () => {
    await page.goto(PATH);
    await page.getByLabel("Cambio", { exact: true }).selectOption("Bajar");
    await page.getByLabel("Porcentaje").fill("10");
    await see(page);
    await expect(rows(page)).toHaveCount(3);
  };
  await preview();
  // 2.25 does not cover 2.00 plus IGV, 2.36.
  await expect(page.getByText("No pudimos comparar")).toHaveCount(0);
  await expect(alert(page, "1 producto no cubriría su último costo.")).toBeVisible();
  await expect(rows(page).first()).toContainText("El precio de lista no cubre el último costo, S/ 2.00 más IGV (18%).");
  await page.route("**/api/v1/igv-rates", (route) => route.abort());
  await preview();
  await expect(alert(page, "No pudimos comparar los precios con el costo")).toBeVisible();
  await tenant.signIn("warehouse");
  await preview();
  await expect(page.getByText("costo")).toHaveCount(0);
  for (const role of ["sales", "accountant"] as const) {
    await tenant.signIn(role);
    await page.goto("/inventory/products");
    await expect(rows(page)).toHaveCount(4);
    await expect(page.getByRole("link", { name: "Cambiar precios" })).toHaveCount(0);
    await page.goto(PATH);
    await expect(page.getByText("No puedes cambiar productos")).toBeVisible();
  }
});

test("too many at once, a failure, and recovering", async ({ page, tenant }) => {
  await setUp(tenant);
  let answer: "many" | "fails" | "real" = "many";
  await page.route(/\/api\/v1\/products\?/, async (route) => {
    if (answer === "fails") return route.fulfill({ status: 500, json: { error: "Falló el servidor." } });
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: answer === "many" ? { ...body, total: 10_001 } : body });
  });
  await page.goto(PATH);
  await page.getByLabel("Porcentaje").fill("10");
  await see(page);
  await expect(alert(page, "Son 10,001 productos y se cambian hasta 1,000 a la vez.")).toBeVisible();
  answer = "fails";
  await see(page);
  await expect(alert(page, "Falló el servidor.")).toBeVisible();
  answer = "real";
  await see(page);
  await expect(rows(page)).toHaveCount(3);
});
