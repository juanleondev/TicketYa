import { expect, test } from "@playwright/test";
import { expectNoteSynced, openPayment, setupDevice, unlockPos } from "./helpers";

/**
 * Runs only against the OpenNext production build (playwright.prod.config.ts):
 * the service worker is not registered under `next dev`.
 */

test("production build: POS reloads and works fully offline", async ({ page, context }) => {
  const sellerName = "Offline Prod Seller";
  await setupDevice(page, sellerName);
  // Let the service worker install and take control, then load the POS once more under it.
  await page.waitForFunction(async () => (await navigator.serviceWorker.ready).active !== null);
  await page.reload();
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

  await context.setOffline(true);
  await page.reload();
  await unlockPos(page, sellerName);
  await page.getByRole("searchbox", { name: "Buscar producto" }).fill("wheelbarow");
  await page
    .getByRole("list", { name: "Resultados" })
    .getByRole("button")
    .filter({ hasText: /^Wheelbarrow/ })
    .first()
    .click();
  const payment = await openPayment(page);
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(page.getByText("Nota NV01-00000001 emitida")).toBeVisible();

  // A route never opened online must still load offline from the service worker cache.
  await page.goto("/pos/history");
  await expect(page.getByRole("heading", { name: "Historial de notas" })).toBeVisible();
  await expect(page.getByText("NV01-00000001")).toBeVisible();

  await context.setOffline(false);
  await expectNoteSynced(page, "NV01-00000001");
});
