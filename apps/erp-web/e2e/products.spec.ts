import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { COMPANY, comeBack, expect, leaveUnsaved, type Tenant, test } from "./helpers";

const PATH = "/inventory/products";
const API = "**/api/v1/products/**";
const rows = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
const alert = (page: Page, text: string) => page.getByRole("alert").filter({ hasText: text });
const title = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });
const search = (page: Page) => page.getByRole("searchbox", { name: "Buscar por código o descripción" });

interface Row {
  id: string;
  name: string;
}

async function setUp(tenant: Tenant) {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  const { units } = (await tenant.read("/api/v1/units")) as { units: Row[] };
  const unitId = units.find(({ name }) => name === "Unidad")?.id;
  const add = async (path: string, data: object) =>
    Object.values(await tenant.write<Record<string, Row>>("POST", `/api/v1/${path}`, data))[0] as Row;
  const bearings = await add("product-families", { name: "Rodamientos" });
  const tools = await add("product-families", { name: "Herramientas" });
  const balls = await add("product-groups", { familyId: bearings.id, name: "De bolas" });
  const brand = await add("brands", { name: "Ñandú" });
  const supplier = await add("parties", {
    docType: "ruc",
    docNumber: "20999999027",
    name: "Importadora Prueba S.A.",
    isSupplier: true,
  });
  const bearing = await add("products", {
    name: "Rodamiento rígido de bolas",
    sku: "6205-2RS",
    previousCode: "ROD-0417",
    barcode: "7750000000012",
    familyId: bearings.id,
    groupId: balls.id,
    brandId: brand.id,
    supplierId: supplier.id,
    unitId,
    listPrice: "25.50",
    minPrice: "22",
  });
  const hammer = await add("products", { name: "Martillo", familyId: tools.id, unitId });
  return { unitId, bearings, tools, balls, brand, supplier, bearing, hammer, add };
}

const read = async (tenant: Tenant, id: string) =>
  ((await tenant.read(`/api/v1/products/${id}`)) as { product: Record<string, unknown> }).product;

/** Purchases do not exist yet, so nothing can set a cost: it is added to what the API answers. */
async function giveCost(page: Page, lastCostPen: string) {
  await page.route(/\/api\/v1\/products(\/|\?)/, async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const body = await response.json();
    for (const product of body.products ?? [body.product]) {
      if ("lastCostPen" in product) Object.assign(product, { lastCostPen, lastCostIgvRate: "18.00" });
    }
    await route.fulfill({ response, json: body });
  });
}

test("finds a product by any of its codes or its description", async ({ page, tenant }) => {
  await setUp(tenant);
  await page.goto("/sales");
  await page.getByRole("link", { name: "Inventario" }).click();
  await expect(page).toHaveURL(new RegExp(`${PATH}$`));
  await expect(rows(page)).toHaveCount(2);
  const row = rows(page).filter({ hasText: "Rodamiento" });
  for (const text of ["6205-2RS", "000001", "Ñandú", "Rodamientos", "De bolas", "Unidad", "S/ 25.50"]) {
    await expect(row).toContainText(text);
  }
  await expect(rows(page).filter({ hasText: "Martillo" })).toContainText("Por acordar");
  for (const q of ["6205.2rs", "rod-0417", "7750000000012", "bolas rigido", "nandu"]) {
    await search(page).fill("martillo");
    await expect(rows(page)).toContainText(["Martillo"]);
    await search(page).fill(q);
    await expect(rows(page), q).toContainText(["Rodamiento rígido de bolas"]);
  }
  await search(page).fill("nada de esto");
  await expect(page.getByText("No hay resultados")).toBeVisible();
});

test("filters by family, brand and state", async ({ page, tenant }) => {
  const { hammer } = await setUp(tenant);
  await tenant.write("PATCH", `/api/v1/products/${hammer.id}`, { active: false });
  await page.goto(PATH);
  await expect(rows(page)).toHaveCount(1);
  await page.getByLabel("Estado").selectOption("Activos e inactivos");
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).filter({ hasText: "Martillo" })).toContainText("Inactivo");
  await page.getByLabel("Familia").selectOption("Herramientas");
  await expect(rows(page)).toContainText(["Martillo"]);
  await page.getByLabel("Marca").selectOption("Ñandú");
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await page.getByLabel("Familia").selectOption("Rodamientos");
  await expect(rows(page)).toContainText(["Rodamiento"]);
  await page.reload();
  await expect(page.getByLabel("Familia")).toHaveValue(/.+/);
  await expect(rows(page)).toContainText(["Rodamiento"]);
});

test("exports each piece of data in its own column, and the cost only to who may see it", async ({ page, tenant }) => {
  await setUp(tenant);
  const sheet = async () => {
    await page.goto(PATH);
    await expect(rows(page)).toHaveCount(2);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Exportar a Excel" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("productos.xlsx");
    return strFromU8(unzipSync(await readFile(await file.path()))["xl/worksheets/sheet1.xml"] ?? new Uint8Array());
  };
  const owner = await sheet();
  for (const text of ["6205-2RS", "ROD-0417", "7750000000012", "<v>25.50</v>", "<v>22.00</v>", "Último costo"]) {
    expect(owner).toContain(text);
  }
  await tenant.signIn("sales");
  expect(await sheet()).not.toContain("costo");
});

test("registers a product with every field", async ({ page, tenant }) => {
  await setUp(tenant);
  await page.goto(PATH);
  await page.getByRole("link", { name: "Nuevo producto" }).click();
  await page.getByRole("button", { name: "Registrar producto" }).click();
  // The browser stops it before it is sent.
  await expect(page.getByLabel("Descripción")).toBeFocused();
  await page.getByLabel("Descripción").fill("Rodamiento de rodillos");
  await page.getByLabel("Código comercial").fill("NU-205");
  await page.getByLabel("Código anterior").fill("ROD-1");
  await page.getByLabel("Código de barras").fill("7750000000029");
  // As a scanner does.
  await page.getByLabel("Código de barras").press("Enter");
  await expect(page.getByLabel("Unidad")).toBeFocused();
  await page.getByLabel("Unidad").selectOption("Unidad");
  await page.getByLabel("Código de producto SUNAT").fill("31171504");
  await expect(page.getByLabel("Grupo").getByRole("option")).toHaveCount(1);
  await page.getByLabel("Familia").selectOption("Rodamientos");
  await page.getByLabel("Grupo").selectOption("De bolas");
  await page.getByLabel("Marca").selectOption("Ñandú");
  await page.getByRole("combobox", { name: "Proveedor habitual" }).pressSequentially("prueba");
  await expect(page.getByRole("option", { name: "Importadora Prueba S.A." })).toBeVisible();
  await page.getByRole("combobox", { name: "Proveedor habitual" }).press("Enter");
  await expect(page.getByRole("combobox", { name: "Proveedor habitual" })).toHaveValue("Importadora Prueba S.A.");
  await page.getByLabel("Precio de lista").fill("30.5");
  await page.getByLabel("Precio mínimo").fill("28");
  await page.getByLabel("IGV", { exact: true }).selectOption("Exonerado");
  await page.getByRole("button", { name: "Registrar producto" }).click();

  await expect(title(page, "Rodamiento de rodillos")).toBeVisible();
  await expect(page).not.toHaveURL(/\/new$/);
  const main = page.getByRole("main");
  for (const text of [
    "Código NU-205 · 000003",
    "ROD-1",
    "7750000000029",
    "31171504",
    "Rodamientos",
    "De bolas",
    "Ñandú",
    "Importadora Prueba S.A.",
    "S/ 30.50",
    "S/ 28.00",
    "Exonerado",
    "Todavía sin compras",
  ]) {
    await expect(main).toContainText(text);
  }
  await page.getByRole("link", { name: "Ver stock" }).click();
  await expect(page.getByText("Todavía no hay movimientos")).toBeVisible();
  await page.getByRole("navigation", { name: "Inventario" }).getByRole("link", { name: "Productos" }).click();
  await expect(rows(page)).toHaveCount(3);
});

test("says what is wrong and keeps what was typed", async ({ page, tenant }) => {
  await setUp(tenant);
  await page.goto(`${PATH}/new`);
  await page.getByLabel("Descripción").fill("   ");
  await page.getByLabel("Unidad").selectOption("Unidad");
  await page.getByLabel("Código comercial").fill("6205-2rs");
  const save = page.getByRole("button", { name: "Registrar producto" });
  await save.click();
  await expect(alert(page, "Escribe la descripción.")).toBeVisible();
  await page.getByLabel("Descripción").fill("Otro rodamiento");
  await page.getByLabel("Precio de lista").fill("12,50");
  await save.click();
  await expect(alert(page, "Revisa los precios")).toBeVisible();
  await page.getByLabel("Precio de lista").fill("10");
  await page.getByLabel("Precio mínimo").fill("11");
  await save.click();
  await expect(alert(page, "El precio mínimo no puede ser mayor que el precio de lista.")).toBeVisible();
  await page.getByLabel("Precio mínimo").fill("");
  await save.click();
  await expect(alert(page, "Ya tienes un producto activo con ese código comercial.")).toBeVisible();
  await expect(page.getByLabel("Descripción")).toHaveValue("Otro rodamiento");
  await page.getByLabel("Código comercial").fill("6205-ZZ");
  await save.click();
  await expect(title(page, "Otro rodamiento")).toBeVisible();
});

test("saving again after a lost answer does not register it twice", async ({ page, tenant }) => {
  await setUp(tenant);
  let lost = 0;
  await page.route("**/api/v1/products", async (route) => {
    if (route.request().method() !== "POST" || lost++ > 0) return route.continue();
    await route.fetch();
    await route.abort();
  });
  await page.goto(`${PATH}/new`);
  await page.getByLabel("Descripción").fill("Una sola vez");
  await page.getByLabel("Unidad").selectOption("Unidad");
  const save = page.getByRole("button", { name: "Registrar producto" });
  await save.click();
  await expect(alert(page, "No hay conexión con el servidor.")).toBeVisible();
  // With other data it cannot be the same request, nor a second product.
  await page.getByLabel("Descripción").fill("Una sola vez, corregido");
  await save.click();
  await expect(alert(page, "El producto ya se registró con lo que escribiste antes.")).toBeVisible();
  await page.getByLabel("Descripción").fill("Una sola vez");
  await save.click();
  await expect(title(page, "Una sola vez")).toBeVisible();
  expect(await tenant.read("/api/v1/products?q=vez")).toMatchObject({ total: 1 });
});

test("edits only what changed, without undoing what someone else saved", async ({ page, tenant }) => {
  const { bearing, tools } = await setUp(tenant);
  await page.goto(`${PATH}/${bearing.id}`);
  await page.getByRole("link", { name: "Editar" }).click();
  await expect(page.getByRole("combobox", { name: "Proveedor habitual" })).toHaveValue("Importadora Prueba S.A.");
  await expect(page.getByLabel("Grupo").locator("option:checked")).toHaveText("De bolas");
  await tenant.write("PATCH", `/api/v1/products/${bearing.id}`, { listPrice: "40" });
  await page.getByLabel("Descripción").fill("Rodamiento 6205");
  // Another family leaves the group out.
  await page.getByLabel("Familia").selectOption("Herramientas");
  await expect(page.getByLabel("Grupo")).toHaveValue("");
  await page.getByRole("button", { name: "Quitar el proveedor" }).click();
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(title(page, "Rodamiento 6205")).toBeVisible();
  await expect(page.getByRole("main")).toContainText("S/ 40.00");
  expect(await read(tenant, bearing.id)).toMatchObject({
    name: "Rodamiento 6205",
    sku: "6205-2RS",
    family: { id: tools.id },
    group: null,
    supplier: null,
    listPrice: "40.00",
    minPrice: "22.00",
  });
});

test("the supplier saved is always the one on the screen", async ({ page, tenant }) => {
  const { bearing, add } = await setUp(tenant);
  await add("parties", {
    docType: "ruc",
    docNumber: "20999999035",
    name: "Pinturas Prueba E.I.R.L.",
    isSupplier: true,
  });
  await page.goto(`${PATH}/${bearing.id}/edit`);
  const picker = page.getByRole("combobox", { name: "Proveedor habitual" });
  await expect(picker).toHaveValue("Importadora Prueba S.A.");
  await picker.press("End");
  await picker.pressSequentially(" nadie");
  await expect(page.getByText("No hay proveedores con ese nombre o documento.")).toBeVisible();
  // Nothing to choose, so Enter does nothing. Once left, the form is not saved until one is chosen.
  await picker.press("Enter");
  await expect(page.getByText("No hay proveedores con ese nombre o documento.")).toBeVisible();
  await page.getByLabel("Descripción").click();
  await expect(alert(page, "Elige el proveedor de la lista.")).toBeVisible();
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(picker).toBeFocused();
  // Escape goes back to the chosen one, and never takes it away.
  await picker.press("Escape");
  await expect(picker).toHaveValue("Importadora Prueba S.A.");
  await picker.press("Escape");
  await expect(picker).toHaveValue("Importadora Prueba S.A.");
  await page.getByLabel("Descripción").click();
  // One click is enough to type over it.
  await picker.click();
  await picker.pressSequentially("pintu");
  await page.getByRole("option", { name: "Pinturas Prueba E.I.R.L." }).click();
  await expect(picker).toHaveValue("Pinturas Prueba E.I.R.L.");
  // Emptying it with the keyboard leaves the product without any.
  await picker.press("ControlOrMeta+a");
  await picker.press("Delete");
  await page.getByLabel("Descripción").click();
  await expect(picker).toHaveValue("");
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(title(page, bearing.name)).toBeVisible();
  expect(await read(tenant, bearing.id)).toMatchObject({ supplier: null });
});

test("a supplier highlighted in the list is taken when saving with the keyboard", async ({ page, tenant }) => {
  const { bearing, add } = await setUp(tenant);
  await page.goto(`${PATH}/${bearing.id}/edit`);
  const picker = page.getByRole("combobox", { name: "Proveedor habitual" });
  await picker.fill("pintu");
  await expect(page.getByText("No hay proveedores con ese nombre o documento.")).toBeVisible();
  // Registered meanwhile, it is found at once.
  await add("parties", {
    docType: "ruc",
    docNumber: "20999999035",
    name: "Pinturas Prueba E.I.R.L.",
    isSupplier: true,
  });
  // With the list open, the rest of the page is hidden from screen readers.
  await page.getByRole("button", { name: "Quitar el proveedor", includeHidden: true }).click();
  await expect(picker).toHaveValue("");
  await expect(page.getByRole("option", { name: "Importadora Prueba S.A." })).toBeVisible();
  await picker.fill("pintu");
  await expect(page.getByRole("option", { name: "Pinturas Prueba E.I.R.L." })).toBeVisible();
  await picker.press("ControlOrMeta+Enter");
  await expect(title(page, bearing.name)).toBeVisible();
  expect(await read(tenant, bearing.id)).toMatchObject({ supplier: { name: "Pinturas Prueba E.I.R.L." } });
});

test("a filter whose options did not load still says that it filters", async ({ page, tenant }) => {
  const { bearings } = await setUp(tenant);
  await page.route("**/api/v1/product-families", (route) => route.abort());
  await page.goto(`${PATH}?familyId=${bearings.id}`);
  await expect(page.getByLabel("Familia").locator("option:checked")).toHaveText("No disponible");
});

test("a brand deleted with the form open is not taken away from the product", async ({ page, tenant }) => {
  const { bearing, brand, bearings, balls, add } = await setUp(tenant);
  await page.clock.install();
  await page.goto(`${PATH}/${bearing.id}/edit`);
  await expect(page.getByLabel("Descripción")).toHaveValue(bearing.name);
  const other = await add("brands", { name: "Norte" });
  const family = await add("product-families", { name: "Transmisión" });
  await tenant.write("PATCH", `/api/v1/products/${bearing.id}`, {
    brandId: other.id,
    familyId: family.id,
    groupId: null,
  });
  await tenant.write("DELETE", `/api/v1/brands/${brand.id}`);
  await tenant.write("DELETE", `/api/v1/product-groups/${balls.id}`);
  await tenant.write("DELETE", `/api/v1/product-families/${bearings.id}`);
  const refreshed = page.waitForResponse(/product-families/);
  await comeBack(page);
  await refreshed;
  await page.getByLabel("Precio de lista").fill("30");
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(title(page, bearing.name)).toBeVisible();
  expect(await read(tenant, bearing.id)).toMatchObject({
    listPrice: "30.00",
    brand: { id: other.id },
    family: { id: family.id },
  });
});

test("asks before losing what was typed", async ({ page, tenant }) => {
  const { bearing } = await setUp(tenant);
  await page.goto(`${PATH}/${bearing.id}/edit`);
  await page.getByLabel("Descripción").fill("A medias");
  await page.getByRole("link", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: "Seguir editando" }).click();
  await expect(page.getByLabel("Descripción")).toHaveValue("A medias");
  await page.getByRole("link", { name: "Cancelar" }).click();
  await leaveUnsaved(page);
  await expect(title(page, bearing.name)).toBeVisible();
});

test("a refresh that fails does not close a form being filled in", async ({ page, tenant }) => {
  const { bearing } = await setUp(tenant);
  await page.clock.install();
  await page.goto(`${PATH}/${bearing.id}/edit`);
  await page.getByLabel("Descripción").fill("A medio escribir");
  await page.route(API, (route) => route.abort());
  await page.clock.fastForward(31_000);
  const failed = page.waitForEvent("requestfailed");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  await failed;
  await page.clock.fastForward(10_000);
  await expect(page.getByLabel("Descripción")).toHaveValue("A medio escribir");
});

/** The server does what it is asked, but its answer never arrives. */
async function loseAnswer(page: Page, url: string, method: string) {
  await page.route(url, async (route) => {
    if (route.request().method() !== method) return route.continue();
    await route.fetch();
    await route.abort();
  });
}

test("a change undone after a lost answer is undone in the server too", async ({ page, tenant }) => {
  const { bearing } = await setUp(tenant);
  await page.goto(`${PATH}/${bearing.id}/edit`);
  await loseAnswer(page, API, "PATCH");
  await page.getByLabel("Precio de lista").fill("255");
  const save = page.getByRole("button", { name: "Guardar cambios" });
  await save.click();
  await expect(alert(page, "No hay conexión con el servidor.")).toBeVisible();
  expect(await read(tenant, bearing.id)).toMatchObject({ listPrice: "255.00" });
  await page.unroute(API);
  await page.getByLabel("Precio de lista").fill("25.50");
  await save.click();
  await expect(title(page, bearing.name)).toBeVisible();
  expect(await read(tenant, bearing.id)).toMatchObject({ listPrice: "25.50" });
});

test("the list shows a product whose answer was lost", async ({ page, tenant }) => {
  await setUp(tenant);
  await page.goto(PATH);
  await expect(rows(page)).toHaveCount(2);
  await page.getByRole("link", { name: "Nuevo producto" }).click();
  await expect(title(page, "Nuevo producto")).toBeVisible();
  await loseAnswer(page, "**/api/v1/products", "POST");
  await page.getByLabel("Descripción").fill("Guante de cuero");
  await page.getByLabel("Unidad").selectOption("Unidad");
  await page.getByRole("button", { name: "Registrar producto" }).click();
  await expect(alert(page, "No hay conexión con el servidor.")).toBeVisible();
  await page.getByRole("link", { name: "Cancelar" }).click();
  await leaveUnsaved(page);
  await expect(rows(page)).toHaveCount(3);
});

test("the form starts with what the server has now, also when its lists are older", async ({ page, tenant }) => {
  const { bearing, add } = await setUp(tenant);
  await page.goto(PATH);
  await page.getByRole("link", { name: bearing.name }).click();
  await expect(title(page, bearing.name)).toBeVisible();
  // The browser already has a copy of all this.
  const family = await add("product-families", { name: "Familia nueva" });
  const brand = await add("brands", { name: "Marca nueva" });
  const changes = { familyId: family.id, groupId: null, brandId: brand.id, listPrice: "50", minPrice: "40" };
  await tenant.write("PATCH", `/api/v1/products/${bearing.id}`, changes);
  await page.getByRole("link", { name: "Editar" }).click();
  await expect(page.getByLabel("Precio mínimo")).toHaveValue("40.00");
  await expect(page.getByLabel("Familia").locator("option:checked")).toHaveText("Familia nueva");
  await page.getByLabel("Descripción").fill("Otro nombre");
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(title(page, "Otro nombre")).toBeVisible();
  expect(await read(tenant, bearing.id)).toMatchObject({ family: { id: family.id }, brand: { id: brand.id } });
});

test("locks the form while it saves, and an older answer does not replace what was saved", async ({ page, tenant }) => {
  const { bearing } = await setUp(tenant);
  await page.clock.install();
  await page.goto(`${PATH}/${bearing.id}/edit`);
  await expect(page.getByLabel("Descripción")).toHaveValue(bearing.name);
  const held: (() => void)[] = [];
  await page.route(API, async (route) => {
    const response = await route.fetch();
    await new Promise<void>((resolve) => held.push(resolve));
    // The browser gave up on the one that was cancelled.
    await route.fulfill({ response }).catch(() => {});
  });
  // Coming back to the tab asks for the product again, and that answer takes long.
  await comeBack(page);
  await expect.poll(() => held.length).toBe(1);
  await page.getByLabel("Descripción").fill("Nombre nuevo");
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByLabel("Descripción")).toBeDisabled();
  await expect.poll(() => held.length).toBe(2);
  held[1]?.();
  await expect(title(page, "Nombre nuevo")).toBeVisible();
  held[0]?.();
  await page.clock.fastForward(1000);
  await expect(title(page, "Nombre nuevo")).toBeVisible();
});

test("duplicates a product without its codes", async ({ page, tenant }) => {
  const { bearing } = await setUp(tenant);
  await page.goto(`${PATH}/${bearing.id}`);
  await page.getByRole("link", { name: "Duplicar" }).click();
  await expect(page.getByLabel("Descripción")).toHaveValue("Rodamiento rígido de bolas");
  for (const code of ["Código comercial", "Código anterior", "Código de barras"]) {
    await expect(page.getByLabel(code)).toHaveValue("");
  }
  await page.getByLabel("Descripción").fill("Rodamiento 6206");
  await page.getByLabel("Código comercial").fill("6206-2RS");
  await page.getByRole("button", { name: "Registrar producto" }).click();
  await expect(title(page, "Rodamiento 6206")).toBeVisible();
  for (const text of ["000003", "De bolas", "Ñandú", "Importadora Prueba S.A.", "S/ 25.50", "S/ 22.00"]) {
    await expect(page.getByRole("main")).toContainText(text);
  }
  expect(await read(tenant, bearing.id)).toMatchObject({ sku: "6205-2RS", barcode: "7750000000012" });
});

test("deactivates and activates, unless its code is taken", async ({ page, tenant }) => {
  const { bearing, unitId, add } = await setUp(tenant);
  await page.goto(`${PATH}/${bearing.id}`);
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "Desactivar" }).click();
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Desactivar" }).click();
  await dialog.getByRole("button", { name: "Desactivar" }).click();
  await expect(alert(page, "Está desactivado")).toBeVisible();
  const other = await add("products", { name: "Reemplazo", sku: "6205-2RS", unitId });
  await page.getByRole("button", { name: "Activar" }).click();
  await dialog.getByRole("button", { name: "Activar" }).click();
  await expect(alert(page, "Ya tienes un producto activo con ese código comercial.")).toBeVisible();
  await tenant.write("PATCH", `/api/v1/products/${other.id}`, { sku: null });
  await dialog.getByRole("button", { name: "Activar" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(alert(page, "Está desactivado")).toHaveCount(0);
  expect(await read(tenant, bearing.id)).toMatchObject({ active: true });
});

test("deletes after asking, keeps the data, and repeats a lost answer", async ({ page, tenant }) => {
  const { bearing } = await setUp(tenant);
  await page.goto(PATH);
  await page.getByRole("link", { name: "Rodamiento rígido de bolas" }).click();
  let lost = 0;
  await page.route(API, async (route) => {
    if (route.request().method() !== "DELETE" || lost++ > 0) return route.continue();
    await route.fetch();
    await route.abort();
  });
  await page.getByRole("button", { name: "Eliminar" }).click();
  const confirm = page.getByRole("dialog").getByRole("button", { name: "Eliminar" });
  await confirm.click();
  await expect(alert(page, "No hay conexión con el servidor.")).toBeVisible();
  await confirm.click();
  await expect(page).toHaveURL(new RegExp(`${PATH}$`));
  await expect(rows(page)).toContainText(["Martillo"]);
  await page.goto(`${PATH}/${bearing.id}`);
  await expect(alert(page, "Está eliminado")).toBeVisible();
  await expect(page.getByRole("main")).toContainText("6205-2RS");
  await expect(page.getByRole("link", { name: "Editar" })).toHaveCount(0);
  await page.goto(`${PATH}/${bearing.id}/edit`);
  await expect(page.getByText("Este producto está eliminado")).toBeVisible();
});

test("warns when the price does not cover the cost, also while it is typed", async ({ page, tenant }) => {
  const { bearing } = await setUp(tenant);
  await giveCost(page, "20.0000000");
  await page.goto(PATH);
  // 25.50 covers 20 plus IGV, 23.60; the minimum price, 22, does not.
  await expect(rows(page).filter({ hasText: "Rodamiento" })).toContainText("Bajo el costo");
  await page.goto(`${PATH}/${bearing.id}`);
  await expect(alert(page, "El precio mínimo no cubre el último costo, S/ 23.60 con IGV.")).toBeVisible();
  await page.getByRole("link", { name: "Editar" }).click();
  await expect(page.getByText("El precio mínimo no cubre")).toBeVisible();
  await page.getByLabel("Precio mínimo").fill("23.60");
  await expect(page.getByText("no cubre el último costo")).toHaveCount(0);
  await page.getByLabel("Precio de lista").fill("23.59");
  await expect(page.getByText("El precio de lista no cubre")).toBeVisible();
});

test("each role sees and does only what the API allows", async ({ page, tenant }) => {
  const { bearing } = await setUp(tenant);
  await giveCost(page, "20.0000000");
  for (const [role, edits, seesCost] of [
    ["warehouse", true, false],
    ["sales", false, false],
    ["accountant", false, true],
  ] as const) {
    await tenant.signIn(role);
    await page.goto(PATH);
    await expect(rows(page)).toHaveCount(2);
    await expect(page.getByRole("link", { name: "Nuevo producto" })).toHaveCount(edits ? 1 : 0);
    await page.goto(`${PATH}/${bearing.id}`);
    await expect(title(page, bearing.name)).toBeVisible();
    await expect(page.getByRole("button", { name: "Eliminar" })).toHaveCount(edits ? 1 : 0);
    await expect(page.getByText("Último costo, con IGV")).toHaveCount(seesCost ? 1 : 0);
    await expect(page.getByText(/^S\/\s23\.60$/)).toHaveCount(seesCost ? 1 : 0);
    await expect(alert(page, "Precio bajo el costo")).toHaveCount(seesCost ? 1 : 0);
    await page.goto(`${PATH}/${bearing.id}/edit`);
    await expect(page.getByText("No puedes cambiar productos")).toHaveCount(edits ? 0 : 1);
  }
});

test("empty, of another business, a cut link and without a company", async ({ page, tenant }) => {
  await page.goto(PATH);
  await expect(page.getByText("No hay productos activos")).toBeVisible();
  await page.goto(`${PATH}/new`);
  await expect(page.getByText("Primero registra los datos de tu empresa")).toBeVisible();
  const { bearing } = await setUp(tenant);
  await page.goto(`${PATH}/cortado`);
  await expect(page.getByText("No encontramos este producto")).toBeVisible();
  await tenant.signInElsewhere();
  await page.goto(`${PATH}/${bearing.id}`);
  await expect(page.getByText("No encontramos este producto")).toBeVisible();
});

test("shows a failure and recovers", async ({ page, tenant }) => {
  const { bearing } = await setUp(tenant);
  await page.route(/\/api\/v1\/(products|brands)/, (route) => route.abort());
  await page.goto(PATH);
  await expect(alert(page, "No se pudo cargar la información")).toBeVisible();
  await page.goto(`${PATH}/new`);
  await expect(alert(page, "No hay conexión con el servidor.")).toBeVisible();
  await page.goto(`${PATH}/${bearing.id}`);
  await expect(alert(page, "No hay conexión con el servidor.")).toBeVisible();
  await page.unroute(/\/api\/v1\/(products|brands)/);
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(title(page, bearing.name)).toBeVisible();
});
