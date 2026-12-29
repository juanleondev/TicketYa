import { expect, type Page, test } from "@playwright/test";
import {
  addFreeItem,
  createSeller,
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
