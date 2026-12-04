import { type Browser, devices, expect, type Locator, type Page, test } from "@playwright/test";
import { addFreeItem, expectNoteSynced, openPayment, setupDevice, uniqueSuffix } from "./helpers";

/**
 * Payment voucher photos: the seller photographs the Yape, Plin or transfer
 * screen the customer shows, with the register's camera or with a phone
 * linked to the register through a QR code.
 */

/** A JPEG that looks like a wallet payment screen, drawn in the page (no fixture file). */
async function voucherPhoto(page: Page): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = 1280;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No canvas");
    ctx.fillStyle = "#5b21b6";
    ctx.fillRect(0, 0, 720, 1280);
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.font = "bold 56px sans-serif";
    ctx.fillText("¡Pago exitoso!", 360, 320);
    ctx.font = "bold 120px sans-serif";
    ctx.fillText("S/ 45.00", 360, 520);
    ctx.font = "40px sans-serif";
    ctx.fillText("Nro. de operación 482913", 360, 680);
    ctx.fillText("04 dic. 2026 - 10:32 a. m.", 360, 750);
    return canvas.toDataURL("image/jpeg", 0.9);
  });
  return {
    name: "voucher.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from(dataUrl.split(",")[1] ?? "", "base64"),
  };
}

/** Cobrar dialog with a single Yape payment for the whole total. */
async function payWithYape(page: Page): Promise<Locator> {
  await addFreeItem(page, `Copper elbow ${uniqueSuffix()}`, "45.00");
  const payment = await openPayment(page);
  await payment.getByLabel("Método").selectOption({ label: "Yape" });
  await payment.getByLabel("N.º de operación").fill("482913");
  await expect(payment.getByText("Foto del comprobante (opcional)")).toBeVisible();
  return payment;
}

async function expectVoucherInAdmin(page: Page, noteNumber: string) {
  await page.goto("/admin");
  const row = page.getByRole("row", { name: new RegExp(noteNumber) });
  // The photo is uploaded right after the note, in the same sync run.
  await expect(async () => {
    await page.keyboard.press("Escape");
    await row.getByRole("button", { name: "Ver detalle" }).click();
    await expect(page.getByRole("link", { name: "Ver comprobante" })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  const image = page.getByRole("link", { name: "Ver comprobante" }).locator("img");
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
}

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
