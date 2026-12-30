import { expect, type Page, test } from "@playwright/test";
import {
  activateThisDevice,
  addFreeItem,
  createSeller,
  expectNoteSynced,
  openAdminSection,
  openPayment,
  signUpAndOnboard,
  stubPrint,
  unlockPos,
} from "./helpers";

/** `database_id` of the local D1 in apps/api/wrangler.jsonc. */
const DATABASE = "00000000-0000-0000-0000-000000000000";

/** No screen turns the ERP on, on purpose, and only the ERP makes a sale fail: both are set in the local D1. */
async function sql(page: Page, statement: string) {
  const url = `http://localhost:8787/cdn-cgi/local/explorer/api/d1/database/${DATABASE}/raw`;
  const response = await page.request.post(url, { data: { sql: statement } });
  expect(response.ok(), await response.text()).toBe(true);
}

async function sell(page: Page, description: string, price: string, noteNumber: string) {
  await addFreeItem(page, description, price);
  const payment = await openPayment(page);
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(page.getByText(`Nota ${noteNumber} emitida`)).toBeVisible();
}

test("an owner sees the sales the ERP does not have, resends one and decides about older ones", async ({ page }) => {
  await stubPrint(page);
  await signUpAndOnboard(page);
  const nav = page.getByRole("navigation", { name: "Administración" });
  await expect(nav.getByRole("link", { name: "Exportaciones" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Envíos al ERP" })).toHaveCount(0);
  const { tenantId } = await (await page.request.get("/api/v1/admin/me")).json();

  await createSeller(page, "Rosa Seller");
  await activateThisDevice(page);
  await unlockPos(page, "Rosa Seller");
  // Two sales without connection, then the ERP is enabled, then the register syncs.
  await page.context().setOffline(true);
  await sell(page, "Offline hinge", "9.00", "NV01-00000001");
  await sell(page, "Offline screw", "4.00", "NV01-00000002");
  await sql(page, `UPDATE tenant_settings SET erp_enabled_at = ${Date.now()} WHERE tenant_id = '${tenantId}'`);
  await page.context().setOffline(false);
  await expectNoteSynced(page, "NV01-00000002");
  await page.getByRole("navigation", { name: "Caja" }).getByRole("link", { name: "Vender" }).click();
  await sell(page, "Steel hinge", "12.00", "NV01-00000003");
  await expectNoteSynced(page, "NV01-00000003");

  await page.goto("/admin");
  await expect(nav.getByRole("link", { name: "Envíos al ERP 2 por revisar" })).toBeVisible();
  // On a tablet the menu scrolls sideways; the badge at its end must not widen the page.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.screen.width)).toBeLessThanOrEqual(0);
  await nav.getByRole("link", { name: /Envíos al ERP/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Envíos al ERP" })).toBeVisible();
  const row = (number: number) => page.getByRole("row", { name: new RegExp(`NV01-0000000${number}`) });
  await expect(row(3)).toContainText("Enviada. Falta que el ERP confirme.");
  await expect(page.getByRole("row", { name: /NV01-/ })).toHaveCount(1);

  await sql(
    page,
    `UPDATE domain_event SET delivery_error = 'dead_letter' WHERE tenant_id = '${tenantId}' AND published_at IS NOT NULL`,
  );
  await page.reload();
  await expect(row(3)).toContainText("El ERP no pudo procesarla.");
  await row(3).getByRole("button", { name: "Reenviar" }).click();
  await expect(page.getByText("Se está enviando de nuevo.")).toBeVisible();
  await expect(row(3)).toContainText("Enviada. Falta que el ERP confirme.");

  await page.getByRole("tab", { name: "Por decidir (2)" }).click();
  await row(1).getByRole("button", { name: "No enviar" }).click();
  await expect(page.getByText("No se enviará al ERP: 1 venta.")).toBeVisible();
  await expect(row(1)).toHaveCount(0);
  await row(2).getByRole("button", { name: "Enviar", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Enviar la nota NV01-00000002" });
  await expect(dialog).toContainText("No se puede deshacer.");
  await dialog.getByRole("button", { name: "Enviar al ERP" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("No hay ventas por decidir")).toBeVisible();
  await expect(nav.getByRole("link", { name: "Envíos al ERP", exact: true })).toBeVisible();

  // Someone changes their mind about the first one.
  await page.getByRole("tab", { name: "No enviadas" }).click();
  await expect(row(1)).toContainText("Decidiste no enviarla");
  await row(1).getByRole("button", { name: "Enviar", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Enviar al ERP" }).click();
  await expect(page.getByText("No dejaste ninguna venta sin enviar")).toBeVisible();
  await page.getByRole("tab", { name: /Por entregar/ }).click();
  await expect(page.getByRole("row", { name: /NV01-/ })).toHaveCount(3);

  await openAdminSection(page, "Notas de venta");
});
