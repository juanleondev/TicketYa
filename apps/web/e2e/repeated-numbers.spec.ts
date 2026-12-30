import { type Browser, expect, type Page, test } from "@playwright/test";
import {
  addFreeItem,
  expectNoteSynced,
  expectVoucherInAdmin,
  openAdminSection,
  openPayment,
  payWithYape,
  setupDevice,
  unlockPos,
  voucherPhoto,
} from "./helpers";

/** One register activated in two devices: the first one had sales to send, and the second repeats their numbers. */
const PUSHES = /\/api\/v1\/pos\/(sale-notes|vouchers\/[^/]+)$/;

async function sell(page: Page, description: string, price: string, number: string) {
  await addFreeItem(page, description, price);
  await (await openPayment(page)).getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(page.getByText(`Nota ${number} emitida`)).toBeVisible();
}

const openTab = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Caja" }).getByRole("link", { name, exact: true }).click();

/** The same administrator in another device. */
async function secondDevice(browser: Browser, page: Page): Promise<Page> {
  const { cookies } = await page.context().storageState();
  const context = await browser.newContext({ storageState: { cookies, origins: [] } });
  const other = await context.newPage();
  await other.goto("/admin");
  return other;
}

async function openActivation(page: Page) {
  await openAdminSection(page, "Cajas");
  await page.getByRole("row", { name: /NV01/ }).getByRole("button", { name: "Activar este dispositivo" }).click();
  return page.getByRole("dialog", { name: "Activar este dispositivo" });
}

test("a sale with a repeated number is kept apart until an administrator decides", async ({ page, browser }) => {
  await setupDevice(page, "Rosa Seller");
  await expect(page.getByRole("button", { name: "Sincronizar ahora" })).toBeEnabled();
  await page.context().route(PUSHES, (route) => route.abort());
  const payment = await payWithYape(page);
  await payment.locator("input[type=file]").setInputFiles(await voucherPhoto(page));
  await expect(payment.getByText("Comprobante adjunto")).toBeVisible();
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(page.getByText("Nota NV01-00000001 emitida")).toBeVisible();
  await sell(page, "Brass hinge", "12.00", "NV01-00000002");
  await expect(page.getByText("2 notas pendientes")).toBeVisible();

  // Whoever activates the register in another device sees when the first one last synced.
  const second = await secondDevice(browser, page);
  const activation = await openActivation(second);
  await expect(activation.getByRole("alert")).toContainText(/lo había enviado todo fue el \d{2}\/\d{2}\/\d{4}/);
  await expect(activation.getByRole("alert")).toContainText("repetirán números");
  await activation.getByRole("button", { name: "Activar y abrir caja" }).click();
  await unlockPos(second, "Rosa Seller");
  await sell(second, "Steel nail", "5.00", "NV01-00000001");
  await sell(second, "Brass hinge", "12.00", "NV01-00000002");
  await expectNoteSynced(second, "NV01-00000002");

  // The first one gets the register back and sends what it had.
  await page.context().unroute(PUSHES);
  await page.goto("/admin");
  await (await openActivation(page)).getByRole("button", { name: "Activar y abrir caja" }).click();
  await unlockPos(page, "Rosa Seller");
  await expect(page.getByRole("link", { name: "2 notas por revisar" })).toBeVisible({ timeout: 30_000 });
  await openTab(page, "Historial");
  const note = (number: string) => page.getByRole("main").getByRole("listitem").filter({ hasText: number });
  await expect(note("NV01-00000001")).toContainText("Otra venta ya tiene este número.");
  await expect(note("NV01-00000001").getByRole("button", { name: "Volver a enviar" })).toHaveCount(0);
  await openTab(page, "Caja");
  await expect(page.getByRole("main")).not.toContainText("12.00");

  // In the panel they count nowhere, and both sales can be compared.
  const totals = second.getByRole("row", { name: /NV01-0000000/ });
  await second.goto("/admin");
  await expect(totals).toHaveCount(2);
  await openAdminSection(second, "Ventas por revisar");
  const held = second.getByRole("list", { name: "Ventas" }).getByRole("listitem");
  await expect(held).toHaveCount(2);
  await held.filter({ hasText: "NV01-00000001" }).getByRole("button", { name: "Revisar" }).click();
  const review = second.getByRole("dialog", { name: "Dos ventas con el número NV01-00000001" });
  await expect(review.getByRole("region", { name: "Por revisar" })).toContainText("Copper elbow");
  await expect(review.getByRole("region", { name: "Por revisar" }).getByText("Ver comprobante")).toBeVisible();
  await expect(review.getByRole("region", { name: "Ya registrada" })).toContainText("Steel nail");
  await review.getByRole("button", { name: "Es otra venta, registrar" }).click();
  await expect(second.getByText("Venta registrada con el número REP-00000001.")).toBeVisible();
  await expect(held).toHaveCount(1);

  await held.getByRole("button", { name: "Revisar" }).click();
  const same = second.getByRole("dialog", { name: "Dos ventas con el número NV01-00000002" });
  await same.getByRole("button", { name: "Es la misma venta, descartar" }).click();
  await same.getByLabel("¿Por qué se descarta?").fill("Se escribió dos veces");
  await same.getByRole("button", { name: "Confirmar descarte" }).click();
  await expect(second.getByText("No hay ventas por revisar")).toBeVisible();
  await second.getByLabel("Estado").selectOption("discarded");
  await expect(held).toContainText("Motivo: Se escribió dos veces");

  // Each register learns it on its next sync.
  await page.getByRole("button", { name: "Sincronizar ahora" }).press("Enter");
  await openTab(page, "Historial");
  await expect(note("NV01-00000001")).toContainText("Sincronizada", { timeout: 30_000 });
  await expect(note("NV01-00000002")).toContainText("Descartada");
  await expect(page.getByRole("link", { name: /notas? (por revisar|rechazada)/ })).toHaveCount(0);
  await expectVoucherInAdmin(second, "REP-00000001");
  await second.context().close();
});
