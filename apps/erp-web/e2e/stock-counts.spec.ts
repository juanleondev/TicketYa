import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { buildXlsx, type XlsxCell } from "@ticketya/shared/xlsx";
import { expect, leaveUnsaved, type Tenant, test } from "./helpers";
import { openShop } from "./stock-data";

const PATH = "/inventory/counts";
const NAIL = "Clavo de acero";
const TUBE = "Tubo PVC";
const search = (page: Page) => page.getByRole("combobox", { name: "Producto" });
const pending = (page: Page) => page.getByRole("list", { name: "Por guardar" });
const quantity = (page: Page, name: string) => pending(page).getByLabel(name, { exact: true });
const row = (page: Page, name: string) => page.getByRole("table").getByRole("row").filter({ hasText: name });
const save = (page: Page) => page.getByRole("button", { name: "Guardar lo contado" }).click();
const apply = (page: Page) => page.getByRole("button", { name: "Aplicar al stock" });
const total = (page: Page, label: string) =>
  page.getByRole("definition").and(page.locator(`dt:text-is("${label}") + dd`));

async function stocked(tenant: Tenant) {
  const shop = await openShop(tenant);
  const nail = await shop.add(NAIL, { sku: "CLA-1" });
  const tube = await shop.add(TUBE);
  await shop.add("Cinta aislante");
  await shop.move(nail, shop.center.warehouseId, "purchase", "100");
  await shop.move(tube, shop.center.warehouseId, "purchase", "10");
  const stockOf = async (id: string) => {
    const { warehouses } = await tenant.read<{ warehouses: { warehouseId: string; quantity: string }[] }>(
      `/api/v1/stock/${id}`,
    );
    return warehouses.find((row) => row.warehouseId === shop.center.warehouseId)?.quantity;
  };
  const start = async (warehouseId = shop.center.warehouseId) =>
    (await tenant.write<{ count: { id: string } }>("POST", "/api/v1/stock-counts", { warehouseId })).count.id;
  return { ...shop, nail, tube, stockOf, start };
}

test("counts while the shop sells, and applies only the differences", async ({ page, tenant }) => {
  const { nail, tube, center, move, stockOf } = await stocked(tenant);
  await page.goto("/inventory/stock");
  await page.getByRole("link", { name: "Conteos" }).click();
  await expect(page.getByText("Todavía no hay conteos en Centro")).toBeVisible();
  await page.getByRole("button", { name: "Empezar conteo" }).click();
  await page.getByLabel("Nota (opcional)").fill("Fin de mes");
  await page.getByRole("button", { name: "Empezar", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Conteo N.º 1" })).toBeVisible();
  await expect(total(page, "Sin contar")).toHaveText("3");
  await expect(apply(page)).toBeDisabled();

  // From the list, and then by name.
  await page.getByRole("button", { name: `Contar ${NAIL}` }).click();
  await expect(quantity(page, NAIL)).toBeFocused();
  await page.keyboard.type("97");
  await page.keyboard.press("Enter");
  await expect(search(page)).toBeFocused();
  await search(page).pressSequentially("tubo");
  await page.getByRole("option", { name: TUBE }).click();
  await expect(quantity(page, TUBE)).toBeFocused();
  await page.keyboard.type("10");
  // Sold after counting them and before saving: not a difference.
  await page.waitForTimeout(1500);
  await move(nail, center.warehouseId, "sale", "5", { type: "sale_note", id: randomUUID() });
  await save(page);
  await expect(page.getByText("Se guardaron 2 productos.")).toBeVisible();
  await expect(row(page, NAIL)).toContainText("-3");
  await expect(row(page, TUBE)).toContainText("Igual");
  await expect(total(page, "Con diferencia")).toHaveText("1");
  await page.getByLabel("Mostrar").selectOption({ label: "Con diferencia" });
  await expect(row(page, TUBE)).toBeHidden();

  await apply(page).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Se corregirá el stock de 1 producto de 2 contados.");
  await expect(dialog).toContainText("Falta contar 1 producto: su stock se queda como está.");
  await dialog.getByRole("button", { name: "Aplicar al stock" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Aplicado", { exact: true })).toBeVisible();
  await expect(search(page)).toBeHidden();
  expect(await stockOf(nail)).toBe("92.0000");
  expect(await stockOf(tube)).toBe("10.0000");
  await row(page, NAIL).getByRole("link", { name: NAIL }).click();
  await expect(page.getByRole("row", { name: /Conteo 1/ })).toContainText("-3");
});

test("reads codes one after another, and says when something was already counted", async ({ page, tenant }) => {
  const { nail, tube, start } = await stocked(tenant);
  await tenant.write("PATCH", `/api/v1/products/${nail}`, { barcode: "7750000000017" });
  await tenant.write("PATCH", `/api/v1/products/${tube}`, { barcode: "7750000000024" });
  await page.goto(`${PATH}/${await start()}`);
  await search(page).click();
  for (const code of ["7750000000017", "7750000000024", "7750000000017"]) {
    await page.keyboard.type(code);
    await page.keyboard.press("Enter");
  }
  await expect(quantity(page, NAIL)).toHaveValue("2");
  await expect(quantity(page, TUBE)).toHaveValue("1");
  await save(page);
  await expect(page.getByText("Se guardaron 2 productos.")).toBeVisible();
  await expect(search(page)).toBeFocused();

  await page.getByRole("button", { name: `Corregir ${NAIL}` }).click();
  await page.keyboard.type("4");
  await expect(pending(page)).toContainText("Ya se contó 2: esto lo reemplaza.");
  // One Enter too many neither saves it nor leaves the search.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(search(page)).toBeFocused();
  await expect(quantity(page, NAIL)).toHaveValue("4");
  // Not until what is typed is saved.
  await expect(apply(page)).toBeDisabled();
  await save(page);
  await expect(page.getByText("Se guardó 1 producto.")).toBeVisible();
  await expect(row(page, NAIL)).toContainText("-96");
  await expect(apply(page)).toBeEnabled();

  // Read by mistake.
  await page.getByRole("button", { name: `Corregir ${TUBE}` }).click();
  await page.getByRole("button", { name: "Quitar del conteo" }).click();
  await expect(page.getByText("Se quitó del conteo.")).toBeVisible();
  await expect(total(page, "Contados")).toHaveText("1");
});

test("two people count at once: nothing is replaced or applied without being seen", async ({ page, tenant }) => {
  const { nail, tube, center, move, start, stockOf } = await stocked(tenant);
  const id = await start();
  const other = (productId: string, quantity: string) =>
    tenant.write("PUT", `/api/v1/stock-counts/${id}/lines`, { lines: [{ productId, quantity }] });
  await page.goto(`${PATH}/${id}`);
  // Answered after the other one saves, it would show their 12, and saving would replace it without a warning.
  const lookedUp = page.waitForResponse((response) => /\/lines\?(.*&)?q=/.test(response.url()));
  await page.getByRole("button", { name: `Contar ${NAIL}` }).click();
  await page.keyboard.type("5");
  await lookedUp;
  await expect(pending(page)).not.toContainText("Ya se contó");
  await other(nail, "12");
  await save(page);
  await expect(page.getByText(`"${NAIL}" ya se contó: 12.`)).toBeVisible();
  await expect(pending(page)).toContainText("Ya se contó 12: esto lo reemplaza.");
  await save(page);
  await expect(page.getByText("Se guardó 1 producto.")).toBeVisible();

  // The same quantity, counted again after goods came in.
  await page.getByRole("button", { name: `Corregir ${NAIL}` }).click();
  await page.keyboard.type("6");
  await page.waitForTimeout(1500);
  await move(nail, center.warehouseId, "purchase", "1");
  await save(page);
  await expect(page.getByText(/Cuéntalo de nuevo/)).toBeVisible();
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "Lo conté de nuevo y hay 6" }).click();
  await save(page);
  await expect(page.getByText("Se guardó 1 producto.")).toBeVisible();

  // Counted by the other one with this page open.
  await expect(total(page, "Contados")).toHaveText("1");
  await other(tube, "8");
  await apply(page).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Se corregirá el stock de 2 productos de 2 contados.");
  await dialog.getByRole("button", { name: "Aplicar al stock" }).click();
  await expect(dialog).toBeHidden();
  expect(await stockOf(nail)).toBe("6.0000");
  expect(await stockOf(tube)).toBe("8.0000");
});

test("codes read while it saves are not lost", async ({ page, tenant }) => {
  const { nail, tube, start } = await stocked(tenant);
  await tenant.write("PATCH", `/api/v1/products/${nail}`, { barcode: "7750000000017" });
  await tenant.write("PATCH", `/api/v1/products/${tube}`, { barcode: "7750000000024" });
  await page.goto(`${PATH}/${await start()}`);
  const read = async (code: string) => {
    await page.keyboard.type(code);
    await page.keyboard.press("Enter");
  };
  await search(page).click();
  await read("7750000000017");
  await expect(quantity(page, NAIL)).toHaveValue("1");
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route("**/lines", async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.fallback();
  });
  await save(page);
  await read("7750000000024");
  await read("7750000000017");
  await expect(quantity(page, TUBE)).toHaveValue("1");
  await expect(quantity(page, NAIL)).toHaveValue("2");
  answer();
  await expect(pending(page)).toContainText("Ya se contó 1: esto lo reemplaza.");
  await expect(quantity(page, NAIL)).toHaveValue("2");
  await expect(quantity(page, TUBE)).toHaveValue("1");
  await save(page);
  await expect(page.getByText("Se guardaron 2 productos.")).toBeVisible();
  await expect(row(page, NAIL)).toContainText("-98");

  // The save is answered before the code: it is one more, not the only one.
  await page.getByRole("button", { name: `Corregir ${NAIL}` }).click();
  await page.keyboard.type("40");
  let find = () => {};
  const looked = new Promise<void>((resolve) => {
    find = resolve;
  });
  await page.route("**/api/v1/stock?*", async (route) => {
    await looked;
    await route.fallback();
  });
  const reading = page.waitForRequest(/stock\?code=/);
  await page.route("**/lines", async (route) => {
    if (route.request().method() === "PUT") await reading;
    await route.fallback();
  });
  await save(page);
  await read("7750000000017");
  await expect(row(page, NAIL)).toContainText("-60");
  find();
  await expect(quantity(page, NAIL)).toHaveValue("41");
  await save(page);
  await expect(row(page, NAIL)).toContainText("-59");
});

test("nothing typed is lost: a wrong quantity, no connection, or leaving", async ({ page, tenant }) => {
  const { start } = await stocked(tenant);
  await page.goto(`${PATH}/${await start()}`);
  await page.getByRole("button", { name: `Contar ${NAIL}` }).click();
  await save(page);
  await expect(page.getByText("Escribe una cantidad, con 4 decimales como máximo.")).toBeVisible();
  await expect(quantity(page, NAIL)).toBeFocused();
  // None is an answer.
  await page.keyboard.type("0");
  let lose = true;
  const keys: (string | undefined)[] = [];
  await page.route("**/lines", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    keys.push(route.request().headers()["idempotency-key"]);
    if (!lose) return route.fallback();
    lose = false;
    await route.fetch();
    await route.abort();
  });
  await save(page);
  await expect(page.getByText("No hay conexión con el servidor.")).toBeVisible();
  await expect(quantity(page, NAIL)).toHaveValue("0");
  await page.getByRole("link", { name: "Stock", exact: true }).click();
  await page.getByRole("button", { name: "Seguir editando" }).click();
  await save(page);
  await expect(page.getByText("Se guardó 1 producto.")).toBeVisible();
  expect(new Set(keys).size).toBe(1);
  await expect(row(page, NAIL)).toContainText("-100");

  await page.getByRole("button", { name: `Contar ${TUBE}` }).click();
  await page.keyboard.type("3");
  await page.getByRole("link", { name: "Stock", exact: true }).click();
  await leaveUnsaved(page);
  await expect(page.getByRole("heading", { name: "Stock", exact: true })).toBeVisible();
});

test("counts one family, and cancels it with a reason", async ({ page, tenant }) => {
  const { add } = await stocked(tenant);
  const { family } = await tenant.write<{ family: { id: string } }>("POST", "/api/v1/product-families", {
    name: "Pinturas",
  });
  await add("Látex blanco", { familyId: family.id });
  await page.goto(PATH);
  await page.getByRole("button", { name: "Empezar conteo" }).click();
  await page.getByLabel("Qué vas a contar").selectOption({ label: "Pinturas" });
  await page.getByRole("button", { name: "Empezar", exact: true }).click();
  await expect(row(page, "Látex blanco")).toBeVisible();
  await expect(row(page, NAIL)).toBeHidden();
  await page.getByRole("button", { name: "Anular" }).click();
  await page.getByLabel("Motivo").fill("Empezamos mañana");
  await page.getByRole("button", { name: "Anular conteo" }).click();
  await expect(page.getByText("Este conteo se anuló")).toBeVisible();
  await expect(page.getByText("Empezamos mañana")).toBeVisible();
  await page.getByRole("link", { name: "Conteos" }).first().click();
  await expect(row(page, "Pinturas")).toContainText("Anulado");
  await page.getByLabel("Estado").selectOption({ label: "Abierto" });
  await expect(page.getByText("No hay resultados")).toBeVisible();
});

test("counts only in its branch, and only the owner and the warehouse", async ({ page, tenant }) => {
  const { center, start } = await stocked(tenant);
  const id = await start();
  await page.goto(`${PATH}/${id}`);
  await page.getByRole("button", { name: `Contar ${NAIL}` }).click();
  await page.keyboard.type("5");
  const branch = page.getByLabel("Sucursal", { exact: true });
  await branch.selectOption({ label: "Norte" });
  await expect(page.getByText("Vuelve a la sucursal del conteo para guardar esto.")).toBeVisible();
  await expect(apply(page)).toBeHidden();
  await branch.selectOption({ label: "Centro" });
  await expect(quantity(page, NAIL)).toHaveValue("5");
  await page.getByRole("button", { name: `Quitar ${NAIL}` }).click();

  await tenant.signInAt([center.id], "sales");
  await page.goto(PATH);
  await expect(row(page, "Todos los productos")).toBeVisible();
  await expect(page.getByRole("button", { name: "Empezar conteo" })).toBeHidden();
  await page.goto(`${PATH}/${id}`);
  await expect(row(page, NAIL)).toBeVisible();
  await expect(search(page)).toBeHidden();
  await expect(apply(page)).toBeHidden();
  await page.goto(`${PATH}/not-an-id`);
  await expect(page.getByText("No encontramos este conteo")).toBeVisible();
});

const excel = (headers: string[], ...rows: XlsxCell[][]) => ({
  name: "conteo.xlsx",
  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  buffer: Buffer.from(buildXlsx([{ name: "Conteo", columns: headers.map((header) => ({ header })), rows }])),
});

test("imports an Excel, and says which rows to fix", async ({ page, tenant }) => {
  const { nail, tube, center, move, start, stockOf } = await stocked(tenant);
  const id = await start();
  await page.goto(`${PATH}/${id}`);
  const open = () => page.getByRole("button", { name: "Importar de Excel" }).click();
  const dialog = page.getByRole("dialog");
  const file = dialog.getByLabel("Archivo");
  const submit = dialog.getByRole("button", { name: "Importar", exact: true });
  const problems = dialog.getByRole("list", { name: "Filas por revisar" });
  const now = () => new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 16);
  await open();
  await file.setInputFiles({ name: "conteo.xlsx", mimeType: "text/csv", buffer: Buffer.from("codigo,contado") });
  await expect(dialog).toContainText("No es un Excel que podamos leer.");

  const headers = ["Código comercial", "Producto", "Contado"];
  await file.setInputFiles(
    excel(headers, ["CLA-1", NAIL, 97], ["X-9", "Otro", 1], [null, "Total", 98], ["CLA-2", "Sin contar"]),
  );
  await expect(dialog).toContainText("2 filas para importar. 1 fila sin cantidad: esos productos siguen como están.");
  await expect(problems).toContainText("Fila 4Falta el código.");
  await file.setInputFiles(excel(headers, ["CLA-1", NAIL, 97], ["X-9", "Otro", 1]));
  await expect(dialog.getByLabel("Qué código es")).toHaveValue("commercial");
  await dialog.getByLabel("Cuándo se contó").fill(now());
  await submit.click();
  await expect(problems).toContainText("Fila 3 · X-9Ningún producto tiene este código.");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await leaveUnsaved(page);
  await expect(total(page, "Contados")).toHaveText("0");

  // Columns it does not know, and a sale after counting.
  await open();
  await file.setInputFiles(excel(["Item", "Total"], ["CLA-1", 97], ["000002", "10"]));
  await expect(submit).toBeEnabled();
  await dialog.getByLabel("Columna del código").selectOption({ label: "Columna A: Item" });
  await dialog.getByLabel("Columna de lo contado").selectOption({ label: "Columna B: Total" });
  await expect(dialog).toContainText("2 filas para importar. La fila 1 se tomó como encabezado.");
  // Chosen again, once it is fixed: what they chose stays.
  await file.setInputFiles(excel(["Item", "Total"], ["CLA-1", 97], ["000002", 10]));
  await expect(dialog.getByLabel("Columna de lo contado")).toHaveValue("1");
  await dialog.getByLabel("Cuándo se contó").fill(now());
  await move(nail, center.warehouseId, "sale", "5", { type: "sale_note", id: randomUUID() });
  await submit.click();
  await expect(page.getByText("Se importaron 2 productos.")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(row(page, NAIL)).toContainText("-3");
  await expect(row(page, TUBE)).toContainText("Igual");

  // What is already counted is only replaced on purpose.
  await open();
  await file.setInputFiles(excel(headers, ["CLA-1", NAIL, 90]));
  await dialog.getByLabel("Cuándo se contó").fill(now());
  await submit.click();
  await expect(problems).toContainText("Fila 2 · CLA-1En este conteo ya hay 97.");
  await dialog.getByLabel("Reemplazar con lo del archivo lo que ya se contó de 1 producto").check();
  await submit.click();
  await expect(page.getByText("Se importó 1 producto.")).toBeVisible();
  await expect(row(page, NAIL)).toContainText("90");
  expect(await stockOf(tube)).toBe("10.0000");
});
