import { readFile } from "node:fs/promises";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import {
  addFreeItem,
  centsToSoles,
  expectNoteSynced,
  openAdminSection,
  openPayment,
  printCalls,
  setupDevice,
  signUpAndOnboard,
  solesToCents,
  uniqueSuffix,
} from "./helpers";

/**
 * End-to-end MVP flow against the real API Worker (wrangler dev) and the web
 * app (next dev, or the OpenNext production build in playwright.prod.config.ts).
 */

test("owner sets up the business, a seller sells at the POS and the admin exports it", async ({ page }) => {
  const sellerName = "Ana Seller";
  await setupDevice(page, sellerName);

  // Catalog product found locally by a misspelled, partial name.
  await page.getByRole("searchbox", { name: "Buscar producto" }).fill("wheelbarow");
  const results = page.getByRole("list", { name: "Resultados" });
  const product = results
    .getByRole("button")
    .filter({ hasText: /^Wheelbarrow/ })
    .first();
  await expect(product).toBeVisible();
  await product.click();
  const cart = page.getByRole("region", { name: "Nota de venta" });
  await expect(cart.getByText(/^Wheelbarrow/)).toBeVisible();

  // Unlisted, free-text item.
  const freeItem = `Custom brass hinge ${uniqueSuffix()}`;
  await addFreeItem(page, freeItem, "12.50");

  // Optional customer.
  await cart.getByRole("button", { name: "Agregar cliente (opcional)" }).click();
  const customerDialog = page.getByRole("dialog", { name: "Cliente" });
  await customerDialog.getByLabel("Documento").selectOption("dni");
  await customerDialog.getByLabel("Número").fill("45678912");
  await customerDialog.getByLabel("Nombre o razón social").fill("Maria Lopez");
  await customerDialog.getByRole("button", { name: "Guardar" }).click();
  await expect(cart.getByText("Maria Lopez")).toBeVisible();

  // Two payment methods: S/ 10.00 cash (tendered S/ 20.00) and the rest with Yape.
  const payment = await openPayment(page);
  const total = solesToCents((await payment.getByText(/^Total a cobrar/).textContent()) ?? "");
  expect(total).toBeGreaterThan(1000);
  await payment.getByLabel("Monto S/").first().fill("10.00");
  await payment.getByRole("button", { name: "Agregar otro método" }).click();
  await payment.getByLabel("Método 2").selectOption({ label: "Yape" });
  await payment
    .getByLabel("Monto S/")
    .nth(1)
    .fill(centsToSoles(total - 1000));
  await payment.getByLabel("N.º de operación").fill("987654");
  await payment.getByLabel("Efectivo recibido (opcional)").fill("20.00");
  await expect(payment.getByText("Vuelto: S/ 10.00")).toBeVisible();
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();

  const noteNumber = "NV01-00000001";
  await expect(page.getByText(`Nota ${noteNumber} emitida`)).toBeVisible();
  await expect(payment).toBeHidden();
  await expect.poll(() => printCalls(page)).toBe(1);
  await expect(page.locator(".pos-print-area")).toContainText("NOTA DE VENTA");
  await expect(cart.getByText("Agrega productos buscando o escaneando, o un ítem libre.")).toBeVisible();

  await expectNoteSynced(page, noteNumber);

  // Admin: the note reached the server.
  await page.goto("/admin");
  const noteRow = page.getByRole("row", { name: new RegExp(noteNumber) });
  await expect(noteRow).toBeVisible();
  await expect(noteRow).toContainText(sellerName);
  await expect(noteRow).toContainText("Maria Lopez");
  await expect(noteRow).toContainText("Por conciliar");

  // The free-text item is pending reconciliation; confirm it as-is.
  await openAdminSection(page, "Ítems por conciliar");
  const itemRow = page.getByRole("row", { name: new RegExp(freeItem) });
  await expect(itemRow).toBeVisible();
  await itemRow.getByRole("button", { name: "Confirmar tal cual" }).click();
  await expect(page.getByText("Ítem confirmado tal cual.")).toBeVisible();
  await expect(page.getByText("No hay ítems pendientes")).toBeVisible();

  // Excel export with the note, downloaded as .xlsx.
  await openAdminSection(page, "Exportaciones");
  await page.getByRole("button", { name: "Generar Excel" }).click();
  await expect(page.getByText("Exportación lista: 1 notas.")).toBeVisible();
  const downloadLink = page.getByRole("link", { name: "Descargar" }).first();
  await expect(downloadLink).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), downloadLink.click()]);
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
  const path = await download.path();
  const bytes = await readFile(path);
  // An .xlsx file is a ZIP archive ("PK\x03\x04").
  expect(bytes.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  expect(bytes.byteLength).toBeGreaterThan(1000);
});

async function goOffline(context: BrowserContext, page: Page) {
  await context.setOffline(true);
  await expect(page.getByText("Sin conexión", { exact: true })).toBeVisible();
}

test("a returning owner signs in straight to the admin panel", async ({ page }) => {
  const { email, password } = await signUpAndOnboard(page);
  await page.getByRole("button", { name: "Salir" }).click();
  await expect(page).toHaveURL(/\/login$/);

  // A new session starts with no organization chosen by the client: it must not ask for onboarding again.
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Notas de venta" })).toBeVisible();
  await expect(page).toHaveURL(/\/admin$/);
});

test("a note issued offline is kept pending and syncs when the connection returns", async ({ page, context }) => {
  const sellerName = "Luis Seller";
  await setupDevice(page, sellerName);

  await goOffline(context, page);

  // Local search keeps working offline.
  await page.getByRole("searchbox", { name: "Buscar producto" }).fill("wheelbarow");
  await page
    .getByRole("list", { name: "Resultados" })
    .getByRole("button")
    .filter({ hasText: /^Wheelbarrow/ })
    .first()
    .click();
  await addFreeItem(page, `Offline sale item ${uniqueSuffix()}`, "8.00");
  const payment = await openPayment(page);
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  const noteNumber = "NV01-00000001";
  await expect(page.getByText(`Nota ${noteNumber} emitida`)).toBeVisible();
  await expect.poll(() => printCalls(page)).toBe(1);
  // Stays in the outbox while offline. (`next dev` cannot load another route offline, so the
  // history page is checked once the connection is back.)
  const pendingBadge = page.getByText("1 nota pendiente");
  await expect(pendingBadge).toBeVisible();

  // The `online` event triggers a sync that pushes the note.
  await context.setOffline(false);
  await expect(page.getByText("En línea", { exact: true })).toBeVisible();
  await expect(pendingBadge).toBeHidden({ timeout: 30_000 });
  await expectNoteSynced(page, noteNumber);

  await page.goto("/admin");
  await expect(page.getByRole("row", { name: new RegExp(noteNumber) })).toContainText(sellerName);
});
