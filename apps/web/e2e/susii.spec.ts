import { expect, type Page, test } from "@playwright/test";
import { activateThisDevice, createSeller, openAdminSection, signUpAndOnboard, stubPrint, unlockPos } from "./helpers";

const SUSII = "http://localhost:8799";

/** Changes the behaviour of the stand-in Susii API; it is shared, so tests here run in series. */
async function control(page: Page, params: Record<string, string>) {
  const response = await page.request.post(`${SUSII}/__control?${new URLSearchParams(params)}`);
  expect(response.ok()).toBe(true);
}

test.describe.configure({ mode: "serial" });

test("the POS searches its copy and confirms the opened product in Susii", async ({ page }, testInfo) => {
  // The stand-in is one server for every project: run once.
  test.skip(testInfo.project.name !== "tablet", "Runs on the tablet project only");
  await control(page, { reset: "1" });
  await stubPrint(page);
  await signUpAndOnboard(page);

  await openAdminSection(page, "Catálogo");
  await page.getByRole("button", { name: "Conectar Susii" }).click();
  const dialog = page.getByRole("dialog", { name: "Conectar Susii" });
  await dialog.getByLabel("Código de negocio").fill("1");
  await dialog.getByLabel("Token").fill("wrong");
  await dialog.getByRole("button", { name: "Probar conexión" }).click();
  await expect(page.getByText(/Susii rechazó el token/)).toBeVisible();
  await dialog.getByLabel("Token").fill("demo-token");
  await dialog.getByRole("button", { name: "Probar conexión" }).click();
  await expect(dialog.getByLabel("Precio de venta")).toHaveValue("selling_price");
  await dialog.getByLabel(/Tipo de cambio/).fill("3.75");
  await dialog.getByRole("button", { name: "Conectar", exact: true }).click();
  await expect(page.getByText("16 recibidos")).toBeVisible({ timeout: 60_000 });

  await createSeller(page, "Rosa");
  await activateThisDevice(page);
  await unlockPos(page, "Rosa");
  const search = page.getByRole("searchbox", { name: "Buscar producto" });
  const results = page.getByRole("list", { name: "Resultados" });
  const cart = page.getByRole("region", { name: "Nota de venta" });

  const product = page.getByRole("dialog");

  // The copy answers at once, even with Susii too slow, typos included.
  await control(page, { delay: "5000", code: "ROD-020", price: "30.00" });
  await search.fill("plumila 20");
  await expect(results.getByText("S/ 28.00")).toBeVisible({ timeout: 1000 });
  await expect(page.getByText(/^Precios guardados hace .* confirmarlo en Susii/)).toBeVisible();

  // Opening a product asks Susii; without an answer the saved price is kept, and says so.
  await results.getByRole("button").first().click();
  await expect(product.getByText("Confirmando en Susii…")).toBeVisible();
  await expect(product.getByText("No se pudo confirmar en Susii")).toBeVisible();
  await control(page, { delay: "0" });
  await product.getByRole("button", { name: "Reintentar" }).click();
  await expect(product.getByText("En stock: 3")).toBeVisible();
  await expect(product.getByText("S/ 30.00")).toBeVisible();
  await expect(product.getByText("Cambió: antes S/ 28.00")).toBeVisible();
  await product.getByRole("button", { name: "Agregar a la nota" }).click();
  await expect(product).toBeHidden();
  await expect(cart.getByText("S/ 30.00").first()).toBeVisible();

  // Sold out since the copy was made.
  await control(page, { code: "ROD-104", stock: "0" });
  await search.fill("ROD-104");
  await results.getByRole("button").first().click();
  await expect(product.getByText("Sin stock")).toBeVisible();
  await expect(product.getByRole("button", { name: "Agregar de todos modos" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(product).toBeHidden();

  // Priced in dollars: converted, with the original price at sight.
  await search.fill("rodaje");
  await expect(results.getByText("Original US$ 4.00")).toBeVisible();
  await results.getByRole("button").first().click();
  await expect(product.getByText("S/ 15.00")).toBeVisible();
  await expect(product.getByText("Original US$ 4.00")).toBeVisible();
  await page.keyboard.press("Escape");

  // Created in Susii after the copy: found by asking for it.
  const code = `NEW-${Date.now()}`;
  await control(page, { add: code, name: `Bujia ${code}`, price: "38.00" });
  await search.fill(code);
  await expect(page.getByText(/No hay productos para/)).toBeVisible();
  await page.getByRole("button", { name: "Buscar en Susii" }).click();
  await results.getByRole("button", { name: new RegExp(code) }).click();
  await product.getByRole("button", { name: "Agregar a la nota" }).click();
  await expect(cart.getByText(`Bujia ${code}`)).toBeVisible();

  // A scanned (or typed) code goes straight to the cart.
  await search.fill("ROD-104");
  await search.press("Enter");
  await expect(cart.getByText("Filtro de gasolina universal")).toBeVisible();
  await expect(page.getByText(/sin stock en Susii/)).toBeVisible();

  // The product found live can be sold: the server accepts the note.
  await cart.getByRole("button", { name: /^Cobrar S\// }).click();
  await page
    .getByRole("dialog", { name: "Cobrar" })
    .getByRole("button", { name: /Confirmar|Emitir|Cobrar/ })
    .last()
    .click();
  await expect(page.getByText(/^Nota .* emitida$/)).toBeVisible();
  await page.getByRole("navigation", { name: "Caja" }).getByRole("link", { name: "Historial" }).click();
  await expect(page.getByRole("main").getByRole("listitem").getByText("Sincronizada")).toBeVisible({ timeout: 70_000 });
});

test("two businesses that agree see each other's products", async ({ browser, page }, testInfo) => {
  test.skip(testInfo.project.name !== "tablet", "Runs on the tablet project only");
  await stubPrint(page);
  await signUpAndOnboard(page);
  await openAdminSection(page, "Catálogo");
  await page.getByRole("tab", { name: "Otros negocios" }).click();
  await page.getByRole("button", { name: "Invitar a un negocio" }).click();
  await page.getByRole("button", { name: "Crear código" }).click();
  const code = await page.getByLabel("Código de invitación").inputValue();
  await page.getByRole("button", { name: "Listo" }).click();

  // The other owner, with the same trial catalog.
  const other = await (await browser.newContext()).newPage();
  await signUpAndOnboard(other);
  await openAdminSection(other, "Catálogo");
  await other.getByRole("tab", { name: "Otros negocios" }).click();
  await other.getByRole("button", { name: "Tengo un código" }).click();
  await other.getByRole("textbox", { name: "Código" }).fill(code);
  await other.getByRole("button", { name: "Continuar" }).click();
  await expect(other.getByRole("dialog", { name: /^¿Compartir con / })).toBeVisible();
  await other.getByRole("button", { name: "Compartir", exact: true }).click();
  await expect(other.getByRole("button", { name: "Dejar de compartir" })).toBeVisible();
  await other.context().close();

  await createSeller(page, "Rosa");
  await activateThisDevice(page);
  await unlockPos(page, "Rosa");
  await page.getByRole("searchbox", { name: "Buscar producto" }).fill("wheelbarrow");
  await page.getByRole("list", { name: "Resultados" }).getByRole("button").first().click();
  const elsewhere = page.getByRole("dialog").getByRole("region", { name: "En otros negocios" });
  await expect(elsewhere.getByText("Mismo producto").first()).toBeVisible();
  await expect(elsewhere.getByText("Stock sin confirmar").first()).toBeVisible();
  await page.getByRole("button", { name: "Agregar a la nota" }).click();
  await expect(page.getByRole("region", { name: "Nota de venta" }).getByText(/wheelbarrow/i)).toBeVisible();
});
