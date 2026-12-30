import { type Browser, devices, expect, test } from "@playwright/test";
import { expectNoteSynced, expectVoucherInAdmin, payWithYape, setupDevice, voucherPhoto } from "./helpers";

/**
 * Payment voucher photos: the seller photographs the Yape, Plin or transfer
 * screen the customer shows, with the register's camera or with a phone
 * linked to the register through a QR code.
 */

async function openPhone(browser: Browser) {
  const context = await browser.newContext({ ...devices["Pixel 7"], baseURL: "http://localhost:3000" });
  return { context, page: await context.newPage() };
}

test("a phone linked with a QR code sends the voucher photo to the register", async ({ page, browser }) => {
  await setupDevice(page, "Rosa Seller");
  const payment = await payWithYape(page);

  await payment.getByRole("button", { name: "Usar celular" }).click();
  const phoneDialog = page.getByRole("dialog", { name: "Foto con el celular" });
  await expect(phoneDialog.getByRole("img", { name: "Código QR para vincular el celular" })).toBeVisible();
  const code = ((await phoneDialog.getByText(/^[A-Z0-9]{3}-[A-Z0-9]{3}$/).textContent()) ?? "").replace("-", "");
  expect(code).toHaveLength(6);

  // The phone already has the page open, then opens the link of the QR code: only the hash changes.
  const phone = await openPhone(browser);
  await phone.page.goto("/c");
  await expect(phone.page.getByRole("heading", { name: "Vincula este celular con la caja" })).toBeVisible();
  await phone.page.goto(`/c#${code}`);
  await expect(phone.page.getByRole("heading", { name: "Caja 1 · Tienda principal" })).toBeVisible();
  await expect(phoneDialog.getByText("Toma la foto del comprobante con el celular vinculado.")).toBeVisible();

  await phone.page.locator("input[type=file]").setInputFiles(await voucherPhoto(phone.page));
  await expect(phone.page.getByRole("img", { name: "Foto del comprobante" })).toBeVisible();
  await phone.page.getByRole("button", { name: "Enviar a Caja 1" }).click();
  await expect(phone.page.getByText("Foto enviada a Caja 1")).toBeVisible();

  await expect(page.getByText("Foto recibida del celular")).toBeVisible();
  await expect(phoneDialog).toBeHidden();
  await expect(payment.getByText("Comprobante adjunto")).toBeVisible();
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(page.getByText("Nota NV01-00000001 emitida")).toBeVisible();
  await expectNoteSynced(page, "NV01-00000001");
  await expectVoucherInAdmin(page, "NV01-00000001");

  // The phone stays linked for the next sale until the register unlinks it.
  await phone.page.reload();
  await expect(phone.page.getByRole("button", { name: "Desvincular este celular" })).toBeVisible();
  await phone.context.close();
});

test("a photo taken with the register's camera is uploaded with the note", async ({ page }) => {
  await setupDevice(page, "Hugo Seller");
  const payment = await payWithYape(page);

  await payment.locator("input[type=file]").setInputFiles(await voucherPhoto(page));
  await expect(payment.getByText("Comprobante adjunto")).toBeVisible();
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(page.getByText("Nota NV01-00000001 emitida")).toBeVisible();
  await expectNoteSynced(page, "NV01-00000001");
  await expectVoucherInAdmin(page, "NV01-00000001");
});
