import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Shared steps for the end-to-end suites. Every test signs up a new owner, so
 * tenants never collide with other tests or earlier runs on the same persisted
 * local state.
 */

export const SELLER_PIN = "2580";

declare global {
  interface Window {
    __printCalls: number;
  }
}

export function uniqueSuffix(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** Thermal printing cannot run headless: count `window.print()` calls instead. */
export async function stubPrint(page: Page) {
  await page.addInitScript(() => {
    window.__printCalls = 0;
    window.print = () => {
      window.__printCalls += 1;
      window.dispatchEvent(new Event("beforeprint"));
    };
  });
}

export function printCalls(page: Page): Promise<number> {
  return page.evaluate(() => window.__printCalls);
}

export async function openAdminSection(page: Page, label: string, heading = label) {
  await page.getByRole("navigation", { name: "Administración" }).getByRole("link", { name: label }).click();
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
}

/** Owner sign-up and onboarding; ends on /admin with a default store, register and mock connector. */
export async function signUpAndOnboard(page: Page): Promise<{ email: string; password: string }> {
  const suffix = uniqueSuffix();
  const email = `owner-${suffix}@e2e.ticketya.test`;
  const password = "e2e-password-123";
  await page.goto("/login");
  await page.getByRole("button", { name: "¿Primera vez? Crea tu cuenta" }).click();
  await page.getByLabel("Nombre", { exact: true }).fill("Owner E2E");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Crear cuenta" }).click();

  await expect(page).toHaveURL(/\/onboarding$/);
  await page.getByLabel("Nombre del negocio").fill(`Ferretería E2E ${suffix}`);
  await page.getByLabel("RUC (opcional)").fill("20123456789");
  await page.getByLabel("Dirección (opcional)").fill("Av. Arequipa 123, Lima");
  await page.getByRole("button", { name: "Crear negocio" }).click();

  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("heading", { level: 1, name: "Notas de venta" })).toBeVisible();
  return { email, password };
}

/** Catálogo: runs "Sincronizar ahora" and waits until the mock catalog is searchable. */
export async function syncCatalog(page: Page) {
  await openAdminSection(page, "Catálogo");
  const syncButton = page.getByRole("button", { name: "Sincronizar ahora" });
  // Onboarding already starts a first sync; wait for it to finish before starting another.
  await expect(syncButton).toBeEnabled({ timeout: 60_000 });
  await syncButton.click();
  await expect(page.getByText("Sincronización iniciada.")).toBeVisible();
  await expect(syncButton).toBeEnabled({ timeout: 60_000 });
  await expect(page.getByText("Correcta").first()).toBeVisible();

  await page.getByRole("tab", { name: "Productos" }).click();
  await page.getByRole("searchbox", { name: "Buscar producto" }).fill("wheelbarrow");
  await expect(page.getByText(/^Wheelbarrow/).first()).toBeVisible();
}

export async function createSeller(page: Page, name: string) {
  await openAdminSection(page, "Equipo");
  await page.getByRole("button", { name: "Agregar vendedor" }).click();
  const dialog = page.getByRole("dialog", { name: "Agregar vendedor" });
  await dialog.getByLabel("Nombre").fill(name);
  await dialog.getByLabel("PIN").fill(SELLER_PIN);
  await dialog.getByRole("button", { name: "Agregar", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("row", { name: new RegExp(name) })).toContainText("Configurado");
}

/** Cajas: "Activar este dispositivo" on Caja 1, which opens /pos. */
export async function activateThisDevice(page: Page) {
  await openAdminSection(page, "Cajas");
  await page
    .getByRole("row", { name: /Caja 1/ })
    .getByRole("button", { name: "Activar este dispositivo" })
    .click();
  await page.getByRole("button", { name: "Activar y abrir caja" }).click();
  await expect(page).toHaveURL(/\/pos$/);
}

/** Waits for the first bootstrap + catalog download, then unlocks with the seller's PIN. */
export async function unlockPos(page: Page, sellerName: string) {
  await expect(page.getByRole("heading", { level: 1, name: sellerName })).toBeVisible({ timeout: 60_000 });
  for (const digit of SELLER_PIN) {
    await page.getByRole("button", { name: digit, exact: true }).click();
  }
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByRole("searchbox", { name: "Buscar producto" })).toBeVisible();
  await expect(page.getByText(/productos disponibles sin conexión/)).toBeVisible({ timeout: 60_000 });
}

export async function setupDevice(page: Page, sellerName: string) {
  await stubPrint(page);
  await signUpAndOnboard(page);
  await syncCatalog(page);
  await createSeller(page, sellerName);
  await activateThisDevice(page);
  await unlockPos(page, sellerName);
}

export async function addFreeItem(page: Page, description: string, price: string) {
  await page.getByRole("searchbox", { name: "Buscar producto" }).fill(description);
  await page.getByLabel("Precio del ítem libre").fill(price);
  await page.getByRole("button", { name: "Agregar", exact: true }).click();
  const cart = page.getByRole("region", { name: "Nota de venta" });
  await expect(cart.getByText(description)).toBeVisible();
  await expect(cart.getByText("Ítem libre")).toBeVisible();
}

export async function openPayment(page: Page) {
  await page
    .getByRole("region", { name: "Nota de venta" })
    .getByRole("button", { name: /^Cobrar S\// })
    .click();
  const dialog = page.getByRole("dialog", { name: "Cobrar" });
  await expect(dialog).toBeVisible();
  return dialog;
}

export function solesToCents(text: string): number {
  const match = /S\/\s*([\d,]+\.\d{2})/.exec(text);
  if (!match?.[1]) throw new Error(`No amount in "${text}"`);
  return Math.round(Number(match[1].replaceAll(",", "")) * 100);
}

export function centsToSoles(cents: number): string {
  return (cents / 100).toFixed(2);
}

export async function expectNoteSynced(page: Page, noteNumber: string) {
  await page.getByRole("navigation", { name: "Caja" }).getByRole("link", { name: "Historial" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Historial de notas" })).toBeVisible();
  const row = page.getByRole("main").getByRole("listitem").filter({ hasText: noteNumber });
  await expect(row).toBeVisible();
  // The sync engine pushes right after issuing and then every 60 s.
  await expect(row.getByText("Sincronizada")).toBeVisible({ timeout: 70_000 });
}

/** `database_id` of the local D1 in apps/api/wrangler.jsonc. */
const DATABASE = "00000000-0000-0000-0000-000000000000";

/** For what no screen does on purpose, such as turning the ERP on: changes the local D1. */
export async function sql(page: Page, statement: string) {
  const url = `http://localhost:8787/cdn-cgi/local/explorer/api/d1/database/${DATABASE}/raw`;
  const response = await page.request.post(url, { data: { sql: statement } });
  expect(response.ok(), await response.text()).toBe(true);
}

export function setErp(page: Page, tenantId: string, enabledAt: number | null) {
  return sql(
    page,
    `UPDATE tenant_settings SET erp_enabled_at = ${enabledAt ?? "NULL"} WHERE tenant_id = '${tenantId}'`,
  );
}

/** A JPEG that looks like a wallet payment screen, drawn in the page (no fixture file). */
export async function voucherPhoto(page: Page): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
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
export async function payWithYape(page: Page): Promise<Locator> {
  await addFreeItem(page, `Copper elbow ${uniqueSuffix()}`, "45.00");
  const payment = await openPayment(page);
  await payment.getByLabel("Método").selectOption({ label: "Yape" });
  await payment.getByLabel("N.º de operación").fill("482913");
  await expect(payment.getByText("Foto del comprobante (opcional)")).toBeVisible();
  return payment;
}

export async function expectVoucherInAdmin(page: Page, noteNumber: string) {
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
