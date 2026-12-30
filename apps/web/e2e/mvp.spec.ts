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

test("the login form keeps what is typed while the closed session is still being checked", async ({ page }) => {
  const { email, password } = await signUpAndOnboard(page);
  // Slow connection: the session check that follows the sign-out takes a while.
  await page.route("**/api/auth/get-session*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await route.continue();
  });
  const sessionChecked = page.waitForResponse("**/api/auth/get-session*");
  await page.getByRole("button", { name: "Salir" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await sessionChecked;

  await expect(page.getByLabel("Correo electrónico")).toHaveValue(email);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Notas de venta" })).toBeVisible();
});

test("the login form stays put when the session check after signing out fails", async ({ page }) => {
  const { email } = await signUpAndOnboard(page);
  await page.route("**/api/auth/get-session*", (route) => route.fulfill({ status: 502, body: "" }));
  await page.getByRole("button", { name: "Salir" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Correo electrónico").fill(email);
  // It used to go back and forth between /admin and an empty form.
  await page.waitForTimeout(2_000);
  await expect(page.getByLabel("Correo electrónico")).toHaveValue(email);
});

test("a failed sign-out is reported and keeps the panel open", async ({ page }) => {
  await signUpAndOnboard(page);
  await page.route("**/api/auth/sign-out", (route) => route.abort());
  await page.getByRole("button", { name: "Salir" }).click();
  await expect(page.getByText("No se pudo cerrar la sesión.", { exact: false })).toBeVisible();
  await expect(page).toHaveURL(/\/admin$/);
});

test("the next account never sees the data of a session closed in another tab", async ({ page, context, browser }) => {
  const other = await browser.newContext();
  const second = await signUpAndOnboard(await other.newPage());
  await other.close();

  const first = await signUpAndOnboard(page);
  await expect(page.getByText(first.email).first()).toBeAttached();
  const otherTab = await context.newPage();
  await otherTab.goto("/admin");
  await otherTab.getByRole("button", { name: "Salir" }).click();

  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Correo electrónico").fill(second.email);
  await page.getByLabel("Contraseña").fill(second.password);
  // The panel must wait for the new account's data instead of showing what it had.
  const profile = page.waitForRequest("**/api/v1/admin/me", { timeout: 15_000 });
  await page.getByRole("button", { name: "Ingresar" }).click();
  await profile;
  await expect(page.getByText(second.email).first()).toBeAttached();
  await expect(page.getByText(first.email)).toHaveCount(0);
});

test("a panel left open follows the account that signed in from another tab", async ({ page, context, browser }) => {
  const other = await browser.newContext();
  const second = await signUpAndOnboard(await other.newPage());
  await other.close();

  const first = await signUpAndOnboard(page);
  // Away from the panel, this tab does not see the session end.
  await page.locator('a[href="/pos"]').filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/pos/);
  const otherTab = await context.newPage();
  await otherTab.goto("/admin");
  await otherTab.getByRole("button", { name: "Salir" }).click();
  await otherTab.getByLabel("Correo electrónico").fill(second.email);
  await otherTab.getByLabel("Contraseña").fill(second.password);
  await otherTab.getByRole("button", { name: "Ingresar" }).click();
  await expect(otherTab.getByRole("heading", { level: 1, name: "Notas de venta" })).toBeVisible();

  await page.goBack();
  await expect(page.getByText(second.email).first()).toBeAttached();
  await expect(page.getByText(first.email)).toHaveCount(0);
});

test("a new account goes to onboarding while the closed session is still being checked", async ({ page }) => {
  await signUpAndOnboard(page);
  await page.route("**/api/auth/get-session*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await route.continue();
  });
  await page.getByRole("button", { name: "Salir" }).click();
  await page.getByRole("button", { name: "¿Primera vez? Crea tu cuenta" }).click();
  await page.getByLabel("Nombre", { exact: true }).fill("Second Owner");
  await page.getByLabel("Correo electrónico").fill(`owner-${uniqueSuffix()}@e2e.ticketya.test`);
  await page.getByLabel("Contraseña").fill("e2e-password-123");
  await page.getByRole("button", { name: "Crear cuenta" }).click();
  // Stays busy on the form until the new session is loaded, instead of opening a panel without permissions.
  const denied = page.getByText("No tienes permisos para realizar esta acción.");
  await expect(page.getByLabel("Nombre del negocio").or(denied)).toBeVisible();
  await expect(denied).toHaveCount(0);
  await expect(page).toHaveURL(/\/onboarding$/);
});

test("a sign-in whose session cannot be loaded says so and can be retried", async ({ page }) => {
  const { email, password } = await signUpAndOnboard(page);
  await page.getByRole("button", { name: "Salir" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.route("**/api/auth/get-session*", (route) => route.fulfill({ status: 502, body: "" }));
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByText("No se pudo abrir el panel. Inténtalo de nuevo.")).toBeVisible();

  await page.unroute("**/api/auth/get-session*");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Notas de venta" })).toBeVisible();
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

test("cash movements from the POS add up in the admin panel and can be voided", async ({ page }) => {
  await setupDevice(page, "Elena Seller");

  // A S/ 30.00 sale paid in cash (the default method).
  await addFreeItem(page, `Cash sale item ${uniqueSuffix()}`, "30.00");
  const payment = await openPayment(page);
  await expect(payment.getByText(/^Total a cobrar/)).toContainText(/S\/\s30\.00/);
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  const noteNumber = "NV01-00000001";
  await expect(page.getByText(`Nota ${noteNumber} emitida`)).toBeVisible();
  await expectNoteSynced(page, noteNumber);

  // A S/ 20.00 loan and a S/ 5.00 repayment of it.
  await page.getByRole("navigation", { name: "Caja" }).getByRole("link", { name: "Caja" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Movimientos de caja" })).toBeVisible();
  await page.getByRole("button", { name: "Registrar movimiento" }).click();
  const dialog = page.getByRole("dialog", { name: "Movimiento de caja" });
  await dialog.getByLabel("Monto").fill("20");
  await dialog.getByLabel("¿A quién se le presta?").fill("Pedro");
  await dialog.getByRole("button", { name: "Registrar salida" }).click();
  await expect(dialog).toBeHidden();
  await page
    .getByRole("list", { name: "Préstamos por cobrar" })
    .getByRole("button", { name: "Registrar devolución" })
    .click();
  await dialog.getByLabel("Monto").fill("5");
  await dialog.getByRole("button", { name: "Registrar ingreso" }).click();
  await expect(dialog).toBeHidden();
  const posMoves = page.getByRole("list", { name: "Movimientos" }).getByRole("listitem");
  await expect(posMoves).toHaveCount(2);
  for (const move of await posMoves.all()) await expect(move).toContainText("Enviado", { timeout: 30_000 });

  const posSummary = page.getByRole("region", { name: "Caja de hoy" });
  await expect(posSummary).toContainText(/Ventas en efectivoS\/\s30\.00/);
  await expect(posSummary).toContainText(/Ingresos\+ S\/\s5\.00/);
  await expect(posSummary).toContainText(/Salidas− S\/\s20\.00/);
  await expect(posSummary).toContainText(/Efectivo esperadoS\/\s15\.00/);

  // The admin panel shows the same figures for the day and register.
  await page.goto("/admin");
  await openAdminSection(page, "Movimientos de caja");
  const dayRow = page.getByRole("region", { name: "Efectivo esperado por día" }).getByRole("row", { name: /Caja 1/ });
  await expect(dayRow.getByRole("cell")).toHaveText([
    /^Caja 1 · NV01$/,
    /^\d{2}\/\d{2}\/\d{4}$/,
    /^S\/\s30\.00$/,
    /^\+ S\/\s5\.00$/,
    /^− S\/\s20\.00$/,
    /^S\/\s15\.00$/,
    /^1 · S\/\s15\.00$/,
  ]);

  const moves = page.getByRole("region", { name: "Movimientos", exact: true });
  const loanRow = moves.getByRole("row").filter({ has: page.getByRole("cell", { name: "Préstamo", exact: true }) });
  const repaymentRow = moves
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "Devolución de préstamo", exact: true }) });
  await expect(loanRow).toContainText("Elena Seller");
  await expect(loanRow).toContainText("Pedro");
  await expect(loanRow).toContainText(/Por cobrar S\/\s15\.00/);
  await expect(repaymentRow).toContainText(/\+ S\/\s5\.00/);

  // Open loans are listed whatever the dates: a loan still owed must not look paid back.
  await page.getByLabel("Desde").fill("2020-01-01");
  await page.getByLabel("Hasta").fill("2020-01-07");
  await expect(page.getByText("No hay movimientos de caja")).toBeVisible();
  await expect(page.getByText("Sin efectivo en estas fechas")).toBeVisible();
  await page.getByLabel("Solo préstamos abiertos").check();
  await expect(moves.getByRole("row")).toHaveCount(2);
  await expect(loanRow).toContainText(/Por cobrar S\/\s15\.00/);
  await page.reload();
  await expect(dayRow).toBeVisible();

  // A loan with active repayments cannot be voided: the API says to void those first.
  const voidDialog = page.getByRole("dialog", { name: "Anular movimiento" });
  const reasonInput = voidDialog.getByLabel("Motivo de la anulación");
  const confirm = voidDialog.getByRole("button", { name: "Confirmar anulación" });
  await loanRow.getByRole("button", { name: "Anular", exact: true }).click();
  await expect(confirm).toBeDisabled();
  await reasonInput.fill("Recorded by mistake");
  await confirm.click();
  await expect(voidDialog.getByRole("alert")).toHaveText("Primero anula las devoluciones de este préstamo.");
  await voidDialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(voidDialog).toBeHidden();

  await repaymentRow.getByRole("button", { name: "Anular", exact: true }).click();
  await reasonInput.fill("Recorded by mistake");
  await confirm.click();
  await expect(voidDialog).toBeHidden();
  await expect(repaymentRow).toContainText("Anulado");
  await expect(loanRow).toContainText(/Por cobrar S\/\s20\.00/);

  await loanRow.getByRole("button", { name: "Anular", exact: true }).click();
  await reasonInput.fill("Recorded by mistake");
  await confirm.click();
  await expect(voidDialog).toBeHidden();
  await expect(loanRow).toContainText("Anulado");
  await expect(loanRow).toContainText("Motivo: Recorded by mistake");
  await expect(loanRow.getByRole("button", { name: "Anular", exact: true })).toHaveCount(0);

  // Voided movements stop counting; the sale stays.
  await expect(dayRow.getByRole("cell")).toHaveText([
    /^Caja 1 · NV01$/,
    /^\d{2}\/\d{2}\/\d{4}$/,
    /^S\/\s30\.00$/,
    /^\+ S\/\s0\.00$/,
    /^− S\/\s0\.00$/,
    /^S\/\s30\.00$/,
    "Ninguno",
  ]);
  await page.getByLabel("Solo préstamos abiertos").check();
  await expect(page.getByText("No hay préstamos abiertos")).toBeVisible();
});
