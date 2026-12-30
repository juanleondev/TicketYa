import type { Page } from "@playwright/test";
import { toLimaDateString } from "@ticketya/shared";
import { COMPANY, expect, type Tenant, test } from "./helpers";

const PATH = "/sales/new";
const POST = "**/api/v1/sales-documents";

type Row = { id: string };
const today = () => toLimaDateString(new Date());

async function setUp(tenant: Tenant) {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  const { units } = await tenant.read<{ units: (Row & { sunatCode: string })[] }>("/api/v1/units");
  const unitId = units.find(({ sunatCode }) => sunatCode === "NIU")?.id;
  const add = (data: object) => tenant.write<{ product: Row }>("POST", "/api/v1/products", { unitId, ...data });
  await add({ name: "Clavo de acero 2 pulgadas", sku: "CLA-2", listPrice: "12.50", minPrice: "11.00" });
  await add({ name: "Martillo carpintero", sku: "MAR-1", listPrice: "45.90" });
  const customer = (data: object) => tenant.write("POST", "/api/v1/parties", { isCustomer: true, ...data });
  await customer({ docType: "ruc", docNumber: "20999999027", name: "Constructora Prueba S.A." });
  await customer({
    docType: "ruc",
    docNumber: "20999999019",
    name: "Ferretera Prueba S.A.",
    paymentTermDays: 30,
    creditLimit: "1000",
  });
  await customer({ docType: "dni", docNumber: "12345678", name: "Rosa Prueba" });
}

const documents = async (tenant: Tenant) => (await tenant.read<{ total: number }>("/api/v1/sales-documents")).total;

const line = (page: Page, number: number) => page.getByRole("listitem", { name: `Línea ${number}`, exact: true });
const review = (page: Page) => page.getByRole("button", { name: "Revisar y emitir" });
const dialog = (page: Page) => page.getByRole("dialog");
const option = (page: Page, name: string) => page.getByRole("option", { name });
const issued = (page: Page, number: string) => page.getByRole("heading", { name: `${number} emitida` });
const unconfirmed = (page: Page) => page.getByRole("heading", { name: "No sabemos si la boleta se emitió" });

async function choose(page: Page, field: string, text: string, name: string) {
  await page.getByRole("combobox", { name: field }).fill(text);
  await option(page, name).click();
}
const addProduct = (page: Page, text: string, name: string) => choose(page, "Agregar producto", text, name);

/** A boleta of one product, ready to be confirmed. */
async function writeBoleta(page: Page) {
  await page.goto(PATH);
  await page.getByText("Boleta", { exact: true }).click();
  await addProduct(page, "clavo", "Clavo de acero");
  await review(page).click();
  await expect(dialog(page).getByText("¿Emitir esta boleta?")).toBeVisible();
}
const confirm = (page: Page) => dialog(page).getByRole("button", { name: "Emitir boleta" });

test.beforeEach(async ({ tenant }) => setUp(tenant));

test("issues a factura with products and a free line", async ({ page, tenant }) => {
  await page.goto("/sales");
  await page.getByRole("link", { name: "Emitir comprobante" }).click();
  await choose(page, "Buscar cliente", "20999999027", "Constructora Prueba");
  await addProduct(page, "cla-2", "Clavo de acero");
  const quantity = line(page, 1).getByLabel("Cantidad");
  await expect(quantity).toBeFocused();
  await expect(line(page, 1).getByLabel("Precio")).toHaveValue("12.50");
  await page.keyboard.type("2.5");
  // Enter goes on to the next product.
  await page.keyboard.press("Enter");
  await page.keyboard.type("martillo");
  await expect(option(page, "Martillo")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(line(page, 2).getByLabel("Cantidad")).toBeFocused();
  // The same product again goes to its line.
  await addProduct(page, "clavo", "Clavo de acero");
  await expect(quantity).toBeFocused();
  await expect(line(page, 3)).toHaveCount(0);
  await page.getByRole("button", { name: "Línea libre" }).click();
  await page.keyboard.type("Servicio de corte");
  await line(page, 3).getByLabel("Unidad").selectOption("Unidad (servicios)");
  await line(page, 3).getByLabel("Precio").fill("88");

  await expect(line(page, 1).getByText("No alcanza: el stock quedaría en -2.5.")).toBeVisible();
  const summary = page.getByRole("complementary", { name: "Resumen" });
  // 31.25 + 45.90 + 88.00
  await expect(summary.getByText("S/ 165.15")).toBeVisible();
  await expect(summary.getByText("S/ 139.96")).toBeVisible();
  await expect(summary.getByText("S/ 25.19")).toBeVisible();
  await review(page).click();
  await expect(dialog(page).getByText("Constructora Prueba S.A.")).toBeVisible();
  await expect(dialog(page).getByText("3 líneas")).toBeVisible();
  expect(await documents(tenant)).toBe(0);
  await dialog(page).getByRole("button", { name: "Emitir factura" }).click();

  await expect(issued(page, "F001-1")).toBeVisible();
  await expect(page.getByText("S/ 165.15")).toBeVisible();
  await expect(page.getByText("Clavo de acero 2 pulgadas: el stock quedó en -2.5.")).toBeVisible();
  await expect(page.getByText("Tiene líneas sin producto")).toBeVisible();
  expect(await documents(tenant)).toBe(1);
  await page.getByRole("button", { name: "Emitir otro" }).click();
  await expect(page.getByText("Todavía no agregas productos.")).toBeVisible();
});

test("says what is missing, and registers a customer without leaving", async ({ page }) => {
  await page.goto(PATH);
  await review(page).click();
  await expect(page.getByText("Elige el cliente de la factura.")).toBeVisible();
  await expect(page.getByText("Agrega al menos un producto.")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Buscar cliente" })).toBeFocused();
  await choose(page, "Buscar cliente", "rosa", "Rosa Prueba");
  await expect(page.getByText("Una factura necesita un cliente con RUC.")).toBeVisible();
  await page.getByText("Boleta", { exact: true }).click();
  await expect(page.getByText("Una factura necesita un cliente con RUC.")).toHaveCount(0);
  await page.getByRole("button", { name: "Cambiar" }).click();

  await addProduct(page, "martillo", "Martillo");
  await line(page, 1).getByLabel("Cantidad").fill("20");
  await line(page, 1).getByLabel("Precio").fill("3,45");
  await expect(line(page, 1).getByText("Precio no válido.")).toBeVisible();
  await line(page, 1).getByLabel("Precio").fill("45");
  await expect(page.getByText("Una boleta de más de S/ 700 necesita los datos del cliente.")).toBeVisible();
  await page.getByRole("button", { name: "Nuevo cliente" }).click();
  await dialog(page).getByLabel("Documento").selectOption("DNI");
  await dialog(page).getByLabel("Número", { exact: true }).fill("87654321");
  await expect(dialog(page).getByLabel("Nombre completo")).toHaveValue("PERSONA DE PRUEBA 321");
  await dialog(page).getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText("DNI 87654321")).toBeVisible();
  await review(page).click();
  await confirm(page).click();
  await expect(issued(page, "B001-1")).toBeVisible();
});

test("two clicks issue one document", async ({ page, tenant }) => {
  await writeBoleta(page);
  await expect(confirm(page)).toBeEnabled();
  await confirm(page).evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(issued(page, "B001-1")).toBeVisible();
  expect(await documents(tenant)).toBe(1);
});

test("a lost answer never issues two, not even after closing the page", async ({ page, tenant }) => {
  await writeBoleta(page);
  // It arrives and is issued, but the answer does not come back.
  await page.route(POST, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await confirm(page).click();
  await expect(unconfirmed(page)).toBeVisible();
  await expect(page.getByText("S/ 12.50")).toBeVisible();
  // There is no form to send another one from.
  await expect(review(page)).toHaveCount(0);
  expect(await documents(tenant)).toBe(1);
  await page.reload();
  await expect(unconfirmed(page)).toBeVisible();
  await page.unroute(POST);
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(issued(page, "B001-1")).toBeVisible();
  expect(await documents(tenant)).toBe(1);
  await page.reload();
  await expect(review(page)).toBeVisible();
});

test("a request that never arrived is issued on the retry, or corrected if it is refused", async ({ page, tenant }) => {
  await writeBoleta(page);
  await page.route(POST, (route) => route.abort());
  await confirm(page).click();
  await expect(unconfirmed(page)).toBeVisible();
  await page.unroute(POST);
  // Meanwhile the company stopped selling without stock.
  await tenant.write("PATCH", "/api/v1/company", { allowNegativeStock: false });
  await page.getByRole("button", { name: "Reintentar" }).click();
  // The API is sure that nothing was saved: back to what was written.
  await expect(page.getByRole("complementary").getByRole("alert")).toContainText("stock");
  await expect(line(page, 1).getByLabel("Precio")).toHaveValue("12.50");
  expect(await documents(tenant)).toBe(0);
  await tenant.write("PATCH", "/api/v1/company", { allowNegativeStock: true });
  await review(page).click();
  await confirm(page).click();
  await expect(issued(page, "B001-1")).toBeVisible();
  expect(await documents(tenant)).toBe(1);
});

test("an error that proves nothing keeps asking, until the user gives up", async ({ page }) => {
  await writeBoleta(page);
  await page.route(POST, (route) => route.fulfill({ status: 500, json: { error: "Error interno del servidor." } }));
  await confirm(page).click();
  await expect(unconfirmed(page)).toBeVisible();
  await page.route(POST, (route) => route.fulfill({ status: 409, json: { error: "Otra operación los usa." } }));
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByText("Otra operación los usa.")).toBeVisible();
  await expect(unconfirmed(page)).toBeVisible();
  await page.getByRole("button", { name: "Dejarla así" }).click();
  await dialog(page).getByRole("button", { name: "Dejarla así" }).click();
  await expect(page.getByText("Todavía no agregas productos.")).toBeVisible();
  await page.reload();
  await expect(review(page)).toBeVisible();
});

test("going to another section loses neither the draft nor the answer", async ({ page }) => {
  await writeBoleta(page);
  await dialog(page).getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("link", { name: "Clientes" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Clientes" })).toBeVisible();
  await page.goBack();
  await expect(line(page, 1).getByLabel("Precio")).toHaveValue("12.50");

  let answer = () => {};
  const waiting = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(POST, async (route) => {
    await waiting;
    await route.continue();
  });
  await review(page).click();
  await confirm(page).click();
  await expect(confirm(page)).toBeDisabled();
  await page.goForward();
  await expect(page.getByRole("heading", { level: 1, name: "Clientes" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("button", { name: "Emitiendo…" })).toBeDisabled();
  answer();
  await expect(issued(page, "B001-1")).toBeVisible();
});

test("in dollars, prices are typed again and the rate is in sight", async ({ page, tenant }) => {
  await page.goto(PATH);
  await choose(page, "Buscar cliente", "constructora", "Constructora Prueba");
  await addProduct(page, "clavo", "Clavo de acero");
  await page.getByLabel("Moneda").selectOption("Dólares");
  await expect(page.getByText("Falta el tipo de cambio")).toBeVisible();
  await expect(review(page)).toBeDisabled();
  const yesterday = toLimaDateString(Date.now() - 86_400_000);
  await tenant.write("PUT", `/api/v1/exchange-rates/${yesterday}`, { buy: "3.740", sell: "3.750" });
  await page.reload();
  await choose(page, "Buscar cliente", "constructora", "Constructora Prueba");
  await addProduct(page, "clavo", "Clavo de acero");
  await page.getByLabel("Moneda").selectOption("Dólares");
  await expect(page.getByText("Tipo de cambio: S/ 3.750")).toBeVisible();
  const notice = `No tenemos el tipo de cambio del ${today().split("-").reverse().join("/")}`;
  await expect(page.getByText(notice)).toBeVisible();
  await expect(line(page, 1).getByLabel("Precio")).toHaveValue("");
  // 2.90 dollars are 10.88 soles, below the minimum of 11.
  await line(page, 1).getByLabel("Precio").fill("2.90");
  await expect(line(page, 1).getByText("Por debajo del precio mínimo.")).toBeVisible();
  await review(page).click();
  await dialog(page).getByRole("button", { name: "Emitir factura" }).click();
  await expect(issued(page, "F001-1")).toBeVisible();
  await expect(page.getByText("US$ 2.90")).toBeVisible();
  await expect(page.getByText(notice)).toBeVisible();
});

test("each role, and only in one branch", async ({ page, tenant }) => {
  await tenant.signIn("sales");
  await page.goto(PATH);
  await addProduct(page, "clavo", "Clavo de acero");
  await line(page, 1).getByLabel("Precio").fill("1");
  await expect(page.getByText("S/ 1.00").first()).toBeVisible();
  await expect(page.getByText("Por debajo")).toHaveCount(0);

  await tenant.signIn("warehouse");
  await page.goto("/sales");
  await expect(page.getByText("La lista todavía no está disponible")).toBeVisible();
  await expect(page.getByRole("link", { name: "Emitir comprobante" })).toHaveCount(0);
  await page.goto(PATH);
  await expect(page.getByText("Tu rol no emite comprobantes")).toBeVisible();

  await tenant.write("POST", "/api/v1/branches", { name: "Norte", establishmentCode: "0001" });
  await tenant.signIn("owner");
  await page.goto(PATH);
  await page.getByLabel("Sucursal").selectOption("Todas las sucursales");
  await expect(page.getByText("Elige una para registrar algo.")).toBeVisible();
  await page.getByLabel("Sucursal").selectOption("Norte");
  await page.getByText("Boleta", { exact: true }).click();
  await addProduct(page, "clavo", "Clavo de acero");
  await review(page).click();
  await expect(dialog(page).getByText("Norte")).toBeVisible();
  await confirm(page).click();
  await expect(issued(page, "B002-1")).toBeVisible();
});

test("Enter before the results takes the exact code, and never guesses", async ({ page }) => {
  await page.goto(PATH);
  await review(page).waitFor();
  const slow = (path: string) =>
    page.route(path, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 700));
      await route.continue();
    });
  await slow("**/api/v1/products?*");
  await slow("**/api/v1/parties/search");
  const products = page.getByRole("combobox", { name: "Agregar producto" });
  // As a scanner does.
  await products.focus();
  await page.keyboard.type("mar-1");
  await page.keyboard.press("Enter");
  await expect(line(page, 1).getByLabel("Descripción")).toHaveCount(0);
  await expect(line(page, 1).getByText("Martillo carpintero")).toBeVisible();
  // The next code goes to the search, not to the quantity.
  await expect(products).toBeFocused();
  await page.keyboard.type("cla-2");
  await page.keyboard.press("Enter");
  await expect(line(page, 2).getByText("Clavo de acero")).toBeVisible();
  await page.keyboard.type("mar-1");
  await expect(option(page, "Martillo")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(line(page, 1).getByLabel("Cantidad")).toHaveValue("2");
  await expect(line(page, 2).getByLabel("Cantidad")).toHaveValue("1");

  await page.getByRole("combobox", { name: "Buscar cliente" }).fill("prueba");
  await page.keyboard.press("Enter");
  await expect(option(page, "Constructora Prueba")).toBeVisible();
  await expect(option(page, "Rosa Prueba")).toBeVisible();
  await expect(page.getByRole("button", { name: "Cambiar" })).toHaveCount(0);
  await option(page, "Rosa Prueba").click();
  await expect(page.getByRole("button", { name: "Cambiar" })).toBeFocused();
});

test("paid with two methods", async ({ page, tenant }) => {
  await page.goto(PATH);
  await page.getByText("Boleta", { exact: true }).click();
  await addProduct(page, "martillo", "Martillo");
  const payment = (number: number) => page.getByRole("listitem", { name: `Pago ${number}`, exact: true });
  await page.getByRole("button", { name: "Otro medio de pago" }).click();
  await expect(payment(1).getByLabel("Monto")).toHaveValue("45.90");
  await payment(1).getByLabel("Monto").fill("20");
  await payment(2).getByLabel("Monto").fill("25");
  await payment(2).getByLabel("Medio de pago").selectOption("Billetera digital");
  await payment(2).getByLabel("N.º de operación").fill("0099");
  await review(page).click();
  await expect(page.getByText("Los pagos suman S/ 45.00 y el total es S/ 45.90.")).toBeVisible();
  await payment(2).getByLabel("Monto").fill("25.90");
  await review(page).click();
  await expect(dialog(page).getByText("Al contado: Efectivo, Billetera digital")).toBeVisible();
  await confirm(page).click();
  await expect(issued(page, "B001-1")).toBeVisible();
  const { documents: list } = await tenant.read<{ documents: Row[] }>("/api/v1/sales-documents");
  const { document } = await tenant.read<{ document: { payment: object } }>(`/api/v1/sales-documents/${list[0]?.id}`);
  expect(document.payment).toMatchObject({
    condition: "cash",
    payments: [
      { method: "cash", amount: "20.00" },
      { method: "wallet", amount: "25.90", reference: "0099" },
    ],
  });
});

test("on credit: only for who has it, in instalments, and within the limit", async ({ page, tenant }) => {
  await page.goto(PATH);
  await choose(page, "Buscar cliente", "constructora", "Constructora Prueba");
  await addProduct(page, "martillo", "Martillo");
  await page.getByText("Al crédito", { exact: true }).click();
  await review(page).click();
  await expect(page.getByText("Constructora Prueba S.A. no tiene crédito.")).toBeVisible();
  await page.getByRole("button", { name: "Cambiar" }).click();
  await choose(page, "Buscar cliente", "ferretera", "Ferretera Prueba");
  await page.getByLabel("Días para pagar").fill("31");
  await expect(page.getByText("De 1 a 30 días.")).toBeVisible();
  await page.getByLabel("Cuotas").selectOption("3");
  const instalment = (number: number) => page.getByRole("listitem", { name: `Cuota ${number}`, exact: true });
  await expect(instalment(3).getByLabel("Monto")).toHaveValue("15.30");
  // The total changes after they were made.
  await line(page, 1).getByLabel("Cantidad").fill("2");
  await review(page).click();
  await expect(page.getByText("Las cuotas suman S/ 45.90 y el total es S/ 91.80.")).toBeVisible();
  await page.getByRole("button", { name: "Repartir de nuevo" }).click();
  await expect(instalment(3).getByLabel("Monto")).toHaveValue("30.60");
  await review(page).click();
  await expect(dialog(page).getByText("Al crédito en 3 cuotas")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Emitir factura" }).click();
  await expect(issued(page, "F001-1")).toBeVisible();
  await expect(page.getByText("Al crédito, vence el")).toBeVisible();

  // Only the API knows what they owe.
  await page.getByRole("button", { name: "Emitir otro" }).click();
  await choose(page, "Buscar cliente", "ferretera", "Ferretera Prueba");
  await addProduct(page, "martillo", "Martillo");
  await line(page, 1).getByLabel("Cantidad").fill("20");
  await page.getByText("Al crédito", { exact: true }).click();
  await review(page).click();
  await dialog(page).getByRole("button", { name: "Emitir factura" }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("su límite de crédito");
  await dialog(page).getByRole("button", { name: "Cancelar" }).click();
  await expect(line(page, 1).getByLabel("Cantidad")).toHaveValue("20");
  expect(await documents(tenant)).toBe(1);
});

test("two tabs: what one does not know, the other cannot forget or send again", async ({ page, context, tenant }) => {
  const other = await context.newPage();
  await other.goto(PATH);
  await other.getByText("Boleta", { exact: true }).click();
  await addProduct(other, "martillo", "Martillo");

  await writeBoleta(page);
  await page.route(POST, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await confirm(page).click();
  await expect(unconfirmed(page)).toBeVisible();
  await review(other).click();
  await confirm(other).click();
  await expect(unconfirmed(other)).toBeVisible();
  expect(await documents(tenant)).toBe(1);
  await other.getByRole("button", { name: "Reintentar" }).click();
  await expect(issued(other, "B001-1")).toBeVisible();
  // The first one learns it, and cannot send it again.
  await expect(page.getByText("ya se resolvió en otra pestaña")).toBeVisible();
  await expect(unconfirmed(page)).toHaveCount(0);
  // What was written in this tab is another sale.
  await other.getByRole("button", { name: "Emitir otro" }).click();
  await expect(line(other, 1).getByText("Martillo carpintero")).toBeVisible();
  expect(await documents(tenant)).toBe(1);
});

test("prices of another currency are refused, and a failed refresh loses nothing", async ({ page, tenant }) => {
  await tenant.write("PUT", `/api/v1/exchange-rates/${today()}`, { buy: "3.740", sell: "3.750" });
  await page.goto(PATH);
  await addProduct(page, "clavo", "Clavo de acero");
  await page.getByLabel("Moneda").selectOption("Dólares");
  await line(page, 1).getByLabel("Precio").fill("S/ 12.50");
  await review(page).click();
  await expect(line(page, 1).getByText("Precio no válido.")).toBeVisible();
  await expect(line(page, 1).getByLabel("Precio")).toHaveValue("S/ 12.50");
  await line(page, 1).getByLabel("Precio").fill("US$ 3.40");
  await expect(page.getByText("US$ 3.40").first()).toBeVisible();
  await page.route("**/api/v1/igv-rates", (route) => route.fulfill({ status: 500, json: { error: "Falló." } }));
  await page.getByRole("link", { name: "Clientes" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Clientes" })).toBeVisible();
  await page.goBack();
  await expect(line(page, 1).getByLabel("Precio")).toHaveValue("3.40");
  await expect(review(page)).toBeVisible();
});

test("the lines can be read next to the menu of a small laptop", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await page.goto(PATH);
  await addProduct(page, "martillo", "Martillo");
  const name = await line(page, 1).getByText("Martillo carpintero").boundingBox();
  const section = await line(page, 1).boundingBox();
  const summary = await page.getByRole("complementary", { name: "Resumen" }).boundingBox();
  expect(name?.width).toBeGreaterThan(150);
  // Below the lines, not on top of them.
  expect(summary?.y).toBeGreaterThan((section?.y ?? 0) + (section?.height ?? 0));
});
