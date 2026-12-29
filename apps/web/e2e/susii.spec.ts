import { expect, type Page, test } from "@playwright/test";
import { activateThisDevice, createSeller, openAdminSection, signUpAndOnboard, stubPrint, unlockPos } from "./helpers";

const SUSII = "http://localhost:8799";

/** Changes the behaviour of the stand-in Susii API; it is shared, so tests here run in series. */
async function control(page: Page, params: Record<string, string>) {
  const response = await page.request.post(`${SUSII}/__control?${new URLSearchParams(params)}`);
  expect(response.ok()).toBe(true);
}

test.describe.configure({ mode: "serial" });

test("the POS searches Susii first and falls back to its copy", async ({ page }, testInfo) => {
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

  // Price changed and product created in Susii after the copy was made.
  const code = `NEW-${Date.now()}`;
  await control(page, { code: "ROD-020", price: "30.00" });
  await control(page, { add: code, name: `Bujia ${code}`, price: "38.00" });
  await search.fill("PR-2041");
  await expect(page.getByText("Precios de Susii, ahora mismo.")).toBeVisible();
  await expect(results.getByText("S/ 30.00")).toBeVisible();
  await expect(results.getByText("Stock 3")).toBeVisible();
  await search.fill(code);
  await results.getByRole("button", { name: new RegExp(code) }).click();
  await expect(cart.getByText(`Bujia ${code}`)).toBeVisible();

  // A typo: Susii has nothing, the copy suggests.
  await search.fill("plumila");
  await expect(page.getByText(/no está así en Susii/)).toBeVisible();
  await expect(results.getByText("Parecido").first()).toBeVisible();

  // Priced in dollars: converted, with the original price at sight.
  await search.fill("rodaje");
  await expect(results.getByText("S/ 15.00")).toBeVisible();
  await expect(results.getByText("Original US$ 4.00")).toBeVisible();
  await search.fill("PR-2041");
  await expect(page.getByText("Precios de Susii, ahora mismo.")).toBeVisible();

  // Too slow: the copy, with a warning; the next search does not wait.
  await control(page, { delay: "5000" });
  await search.fill("filtro");
  await expect(page.getByText(/Susii no responde/)).toBeVisible();
  await expect(results.getByRole("listitem")).toHaveCount(5);
  await search.fill("correa");
  await expect(results.getByText("Correa de distribución i10")).toBeVisible({ timeout: 1000 });

  // Back to normal: retrying asks Susii again.
  await control(page, { delay: "0" });
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByText("Precios de Susii, ahora mismo.")).toBeVisible();

  // A scanned (or typed) code goes straight to the cart.
  await search.fill("ROD-104");
  await search.press("Enter");
  await expect(cart.getByText("Filtro de gasolina universal")).toBeVisible();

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
