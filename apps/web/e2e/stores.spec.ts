import { expect, type Page, test } from "@playwright/test";
import {
  addFreeItem,
  createSeller,
  expectNoteSynced,
  openAdminSection,
  openPayment,
  signUpAndOnboard,
  stubPrint,
  unlockPos,
} from "./helpers";

/** Sells one free item for S/ `price` in cash and returns the printed ticket's text. */
async function sell(page: Page, description: string, price: string, noteNumber: string): Promise<string> {
  await addFreeItem(page, description, price);
  const payment = await openPayment(page);
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(page.getByText(`Nota ${noteNumber} emitida`)).toBeVisible();
  const ticket = page.locator(".pos-print-area");
  await expect(ticket).toContainText(noteNumber);
  return (await ticket.textContent()) ?? "";
}

async function activate(page: Page, series: string) {
  await openAdminSection(page, "Cajas");
  await page
    .getByRole("row", { name: new RegExp(series) })
    .getByRole("button", { name: "Activar este dispositivo" })
    .click();
  await page.getByRole("button", { name: "Activar y abrir caja" }).click();
  await expect(page).toHaveURL(/\/pos$/);
}

test("an owner adds a second store, sells in it and cannot deactivate it while its register is active", async ({
  page,
}) => {
  await stubPrint(page);
  await signUpAndOnboard(page);
  await createSeller(page, "Rosa Seller");

  await openAdminSection(page, "Tiendas");
  await expect(page.getByRole("row", { name: /Tienda principal/ })).toContainText("La del negocio");
  await page.getByRole("button", { name: "Nueva tienda" }).click();
  const dialog = page.getByRole("dialog", { name: "Nueva tienda" });
  await dialog.getByLabel("Nombre").fill("tienda principal");
  await dialog.getByRole("button", { name: "Crear tienda" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Ya tienes una tienda activa con ese nombre.");
  await dialog.getByLabel("Nombre").fill("Tienda Norte");
  await dialog.getByLabel("Dirección (opcional)").fill("Av. Túpac Amaru 100, Comas");
  await dialog.getByRole("button", { name: "Crear tienda" }).click();
  await expect(dialog).toBeHidden();
  const northRow = page.getByRole("row", { name: /Tienda Norte/ });
  await expect(northRow).toContainText("Av. Túpac Amaru 100, Comas");

  await northRow.getByRole("button", { name: "Editar" }).click();
  const edit = page.getByRole("dialog", { name: "Editar tienda" });
  await edit.getByLabel("Teléfono (opcional)").fill("01 555 7788");
  await edit.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(northRow).toContainText("01 555 7788");

  await openAdminSection(page, "Cajas");
  await page.getByRole("button", { name: "Nueva caja" }).click();
  const newRegister = page.getByRole("dialog", { name: "Nueva caja" });
  await newRegister.getByLabel("Tienda").selectOption({ label: "Tienda Norte" });
  await newRegister.getByLabel("Nombre").fill("Caja Norte");
  await newRegister.getByLabel("Serie").fill("NV02");
  await newRegister.getByRole("button", { name: "Crear caja" }).click();
  await expect(newRegister).toBeHidden();

  // The new store's ticket has its own address and phone; the same PIN works in both stores.
  await activate(page, "NV02");
  await unlockPos(page, "Rosa Seller");
  const northTicket = await sell(page, "Brass hinge", "12.00", "NV02-00000001");
  expect(northTicket).toContain("Av. Túpac Amaru 100, Comas");
  expect(northTicket).toContain("Tel. 01 555 7788");
  expect(northTicket).not.toContain("Av. Arequipa 123");

  await page.goto("/admin");
  await activate(page, "NV01");
  await unlockPos(page, "Rosa Seller");
  const mainTicket = await sell(page, "Steel hinge", "8.00", "NV01-00000001");
  expect(mainTicket).toContain("Av. Arequipa 123, Lima");
  expect(mainTicket).not.toContain("Túpac Amaru");

  await page.goto("/admin");
  await openAdminSection(page, "Tiendas");
  await northRow.getByRole("button", { name: "Desactivar" }).click();
  const deactivate = page.getByRole("dialog", { name: "Desactivar Tienda Norte" });
  await deactivate.getByRole("button", { name: "Desactivar tienda" }).click();
  await expect(deactivate.getByRole("alert")).toHaveText(
    "Esta tienda tiene cajas activas. Desactívalas primero en Cajas.",
  );
  await deactivate.getByRole("link", { name: "Ir a Cajas" }).click();
  const registerRow = page.getByRole("row", { name: /NV02/ });
  await registerRow.getByRole("button", { name: "Desactivar" }).click();
  await page.getByRole("button", { name: "Desactivar caja" }).click();
  await expect(registerRow).toContainText("Inactiva");

  await openAdminSection(page, "Tiendas");
  await expect(northRow.getByRole("cell").nth(3)).toHaveText("0");
  await northRow.getByRole("button", { name: "Desactivar" }).click();
  await deactivate.getByRole("button", { name: "Desactivar tienda" }).click();
  await expect(northRow).toContainText("Desactivada");
  await northRow.getByRole("button", { name: "Reactivar" }).click();
  await expect(northRow).not.toContainText("Desactivada");
});

test("a register deactivated while offline sends its sales and then stops selling", async ({ page, browser }) => {
  await stubPrint(page);
  const { email, password } = await signUpAndOnboard(page);
  await createSeller(page, "Rosa Seller");
  await activate(page, "NV01");
  await unlockPos(page, "Rosa Seller");
  await page.context().setOffline(true);
  await sell(page, "Offline hinge", "9.00", "NV01-00000001");
  await expect(page.getByText("1 nota pendiente")).toBeVisible();
  // A second customer is being served when the register goes off.
  await addFreeItem(page, "Held hinge", "4.00");
  const payment = await openPayment(page);
  await payment.getByLabel("Efectivo recibido (opcional)").fill("10.00");

  // The owner deactivates the register from another computer.
  const office = await browser.newPage();
  await office.goto("/login");
  await office.getByLabel("Correo electrónico").fill(email);
  await office.getByLabel("Contraseña").fill(password);
  await office.getByRole("button", { name: "Ingresar" }).click();
  await openAdminSection(office, "Cajas");
  const register = office.getByRole("row", { name: /NV01/ });
  await register.getByRole("button", { name: "Desactivar" }).click();
  await office.getByRole("button", { name: "Desactivar caja" }).click();
  await expect(register).toContainText("Inactiva");

  await page.context().setOffline(false);
  await expect(page.getByText("Termina esta venta.")).toBeVisible({ timeout: 30_000 });
  // The open payment keeps what was typed.
  await expect(payment.getByLabel("Efectivo recibido (opcional)")).toHaveValue("10.00");
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(page.getByRole("heading", { name: "Esta caja está desactivada" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Todas sus ventas y movimientos ya se enviaron.")).toBeVisible();
  // History stays readable, and a failed sync does not bring the sale screen back.
  await page.getByRole("navigation", { name: "Caja" }).getByRole("link", { name: "Historial" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Historial de notas" })).toBeVisible();
  await page.route("**/api/v1/pos/**", (route) => route.abort());
  await page.getByRole("navigation", { name: "Caja" }).getByRole("link", { name: "Vender" }).click();
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByText("Error al sincronizar")).toBeAttached();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Esta caja está desactivada" })).toBeVisible();
  await page.unroute("**/api/v1/pos/**");

  // A reload: the panel keeps the list it loaded before for a few seconds.
  await openAdminSection(office, "Notas de venta");
  await office.reload();
  for (const number of [1, 2]) {
    await expect(office.getByRole("row", { name: new RegExp(`NV01-0000000${number}`) })).toBeVisible();
  }

  // Reactivated, the same device sells again without activating it.
  await openAdminSection(office, "Cajas");
  await register.getByRole("button", { name: "Reactivar" }).click();
  await office.getByRole("button", { name: "Reactivar caja" }).click();
  await expect(register).not.toContainText("Inactiva");
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Rosa Seller" })).toBeVisible();
  await office.close();
});

test("an owner sees each store's sales and cash apart, and the total of both", async ({ page }) => {
  await stubPrint(page);
  await signUpAndOnboard(page);
  await createSeller(page, "Rosa Seller");
  await activate(page, "NV01");
  await unlockPos(page, "Rosa Seller");
  await sell(page, "Steel hinge", "8.00", "NV01-00000001");
  await expectNoteSynced(page, "NV01-00000001");

  // With one store there is nothing about stores in these screens.
  await page.goto("/admin");
  await openAdminSection(page, "Notas de venta");
  await expect(page.getByRole("row", { name: /NV01-00000001/ })).toBeVisible();
  await expect(page.getByLabel("Tienda")).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Tienda" })).toHaveCount(0);
  await expect(page.getByText("Todas las tiendas")).toHaveCount(0);

  await openAdminSection(page, "Tiendas");
  await page.getByRole("button", { name: "Nueva tienda" }).click();
  const newStore = page.getByRole("dialog", { name: "Nueva tienda" });
  await newStore.getByLabel("Nombre").fill("Tienda Norte");
  await newStore.getByRole("button", { name: "Crear tienda" }).click();
  await expect(newStore).toBeHidden();
  await openAdminSection(page, "Cajas");
  await page.getByRole("button", { name: "Nueva caja" }).click();
  const newRegister = page.getByRole("dialog", { name: "Nueva caja" });
  await newRegister.getByLabel("Tienda").selectOption({ label: "Tienda Norte" });
  await newRegister.getByLabel("Nombre").fill("Caja 1");
  await newRegister.getByLabel("Serie").fill("NV02");
  await newRegister.getByRole("button", { name: "Crear caja" }).click();
  await expect(newRegister).toBeHidden();
  await activate(page, "NV02");
  await unlockPos(page, "Rosa Seller");
  await sell(page, "Brass hinge", "12.00", "NV02-00000001");
  await expectNoteSynced(page, "NV02-00000001");

  await page.goto("/admin");
  await openAdminSection(page, "Notas de venta");
  const totals = page.getByRole("region", { name: "Total por tienda" });
  await expect(totals.getByRole("listitem")).toHaveText([
    /Tienda Norte.*12\.00.*1 nota emitida/,
    /Tienda principal.*8\.00.*1 nota emitida/,
    /Todas las tiendas.*20\.00.*2 notas emitidas/,
  ]);
  await page.getByLabel("Tienda", { exact: true }).selectOption({ label: "Tienda Norte" });
  await expect(page.getByRole("row", { name: /NV01-00000001/ })).toHaveCount(0);
  await expect(page.getByRole("row", { name: /NV02-00000001/ })).toContainText("Tienda Norte");
  await expect(totals.getByRole("listitem")).toHaveText([/Tienda Norte.*12\.00/]);

  await openAdminSection(page, "Movimientos de caja");
  const summary = page.getByRole("region", { name: "Efectivo esperado por día" });
  await expect(summary.getByRole("row", { name: /Total Tienda principal/ })).toContainText("8.00");
  await expect(summary.getByRole("row", { name: /Todas las tiendas/ })).toContainText("20.00");
  const register = page.getByLabel("Caja", { exact: true });
  await register.selectOption({ label: "Tienda principal · Caja 1 · NV01" });
  await expect(summary.getByRole("row", { name: /NV02/ })).toHaveCount(0);
  await expect(summary.getByRole("row", { name: /Total/ })).toHaveCount(0);
  // Another store clears the chosen register and offers only its own.
  await page.getByLabel("Tienda", { exact: true }).selectOption({ label: "Tienda Norte" });
  await expect(register).toHaveValue("");
  await expect(register.getByRole("option")).toHaveText(["Todas", "Caja 1 · NV02"]);
  await expect(summary.getByRole("row", { name: /Total Tienda Norte/ })).toContainText("12.00");
  await expect(summary.getByRole("row", { name: /NV01|Todas las tiendas/ })).toHaveCount(0);

  await openAdminSection(page, "Exportaciones");
  await page.getByLabel("Tienda", { exact: true }).selectOption({ label: "Tienda Norte" });
  await page.getByRole("button", { name: "Generar Excel" }).click();
  await expect(page.getByText("Exportación lista: 1 notas.")).toBeVisible();
  await page.getByLabel("Tienda", { exact: true }).selectOption({ label: "Todas" });
  await page.getByRole("button", { name: "Generar Excel" }).click();
  const files = page.getByRole("row", { name: /Descargar/ });
  await expect(files).toHaveCount(2);
  // Newest first: the second file has only the note the first one left out.
  await expect(files.first()).toContainText("Todas");
  await expect(files.first().getByRole("cell").nth(3)).toHaveText("1");
  await expect(files.last()).toContainText("Tienda Norte");
});
