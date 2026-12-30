import { expect, type Page, test } from "@playwright/test";
import {
  activateThisDevice,
  addFreeItem,
  createSeller,
  openPayment,
  setErp,
  signUpAndOnboard,
  sql,
  stubPrint,
  unlockPos,
} from "./helpers";

/** What the ERP would have said of a sale. It does not run here. */
async function report(
  page: Page,
  tenantId: string,
  number: number,
  revision: number,
  change: object,
  voided = null as string | null,
) {
  const document = {
    ...{ id: "0197f0e0-0000-7000-8000-000000000001", type: "boleta", series: "B001", number: 12 },
    ...{ state: "accepted", reason: null, issuedAt: "2026-12-30T15:04:00.000Z", qrText: null, pdfPath: null },
    ...change,
  };
  const voiding = voided && { requestId: "0197f0e0-0000-7000-8000-000000000002", state: voided, reason: null };
  const status = JSON.stringify({ saleNoteId: "x", revision, document, void: voiding, creditNotes: [] });
  await sql(
    page,
    `INSERT OR REPLACE INTO sale_document (sale_note_id, tenant_id, revision, state, status, created_at, updated_at)
     SELECT id, tenant_id, ${revision}, '${document.state}', '${status}', 0, 0 FROM sale_note
     WHERE tenant_id = '${tenantId}' AND number = ${number}`,
  );
}

test("the history shows how each boleta is going, and prints only those that can be given", async ({
  page,
  context,
}) => {
  await stubPrint(page);
  await signUpAndOnboard(page);
  const { tenantId } = await (await page.request.get("/api/v1/admin/me")).json();
  await setErp(page, tenantId, Date.now());
  await page.reload();
  await createSeller(page, "Rosa Seller");
  await activateThisDevice(page);
  await unlockPos(page, "Rosa Seller");
  await page.route("**/document/print", (route) => route.fulfill({ json: { status: "refused", reason: "No aún" } }));
  for (const _ of [1, 2, 3]) {
    await addFreeItem(page, "Steel hinge", "11.80");
    const payment = await openPayment(page);
    await payment.getByText("Boleta", { exact: true }).click();
    await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
    await expect(payment).toBeHidden();
  }
  const nav = page.getByRole("navigation", { name: "Caja" });
  const come = async () => {
    await nav.getByRole("link", { name: "Vender" }).click();
    await expect(page.getByRole("searchbox", { name: "Buscar producto" })).toBeVisible();
    await nav.getByRole("link", { name: "Historial" }).click();
  };
  await come();
  const note = (number: number) =>
    page
      .getByRole("main")
      .getByRole("listitem")
      .filter({ hasText: `NV01-0000000${number}` });
  const printButton = (number: number) => note(number).getByRole("button", { name: "Imprimir boleta" });
  await expect(note(3)).toContainText("Sincronizada");
  await expect(note(1)).toContainText("Boleta pedida");

  await report(page, tenantId, 1, 1, { state: "pending" });
  await report(page, tenantId, 2, 1, { number: 13, state: "rejected", reason: "El RUC no existe." });
  await report(page, tenantId, 3, 1, { number: 14 });
  await come();
  await expect(note(1)).toContainText(/B001-00000012\s*Pendiente/);
  await expect(note(1)).toContainText("SUNAT todavía no responde.");
  await expect(note(2)).toContainText("Rechazada");
  await expect(note(2)).toContainText("El RUC no existe.");
  await expect(printButton(2)).toHaveCount(0);
  await expect(note(3)).toContainText("Aceptada");
  await expect(printButton(3)).toBeVisible();

  // It changes by itself while they look at it.
  await report(page, tenantId, 1, 2, {});
  await expect(note(1)).toContainText("Aceptada", { timeout: 30_000 });

  await sql(page, `UPDATE sale_note SET status = 'voided' WHERE tenant_id = '${tenantId}' AND number = 3`);
  await come();
  await expect(note(3)).toContainText("Nota anulada");
  await expect(note(3)).toContainText("sigue vigente en SUNAT hasta que termine su anulación");
  await expect(printButton(3)).toHaveCount(0);
  await report(page, tenantId, 3, 2, { number: 14, state: "voided" }, "accepted");
  await come();
  await expect(note(3)).toContainText("B001-00000014");
  await expect(note(3)).not.toContainText("sigue vigente");

  await expect(note(3).getByRole("button", { name: "Reimprimir nota" })).toHaveCount(0);

  // The server fails with another list: what was known stays, and it asks again by itself.
  await page.route("**/api/v1/pos/documents", (route) => route.fulfill({ status: 503, json: {} }));
  await nav.getByRole("link", { name: "Vender" }).click();
  await addFreeItem(page, "Paint brush", "5.00");
  const last = await openPayment(page);
  await last.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(last).toBeHidden();
  await nav.getByRole("link", { name: "Historial" }).click();
  await expect(note(4)).toContainText("Sincronizada");
  await expect(note(1)).toContainText("Aceptada");
  await expect(note(3)).toContainText("Nota anulada");
  // Opened again too: a void sale must not look like a good one.
  await page.reload();
  await expect(note(1)).toContainText("Aceptada");
  await expect(note(3)).toContainText("Nota anulada");
  await sql(page, `UPDATE sale_note SET status = 'voided' WHERE tenant_id = '${tenantId}' AND number = 4`);
  await page.unroute("**/api/v1/pos/documents");
  // One without a boleta too.
  await expect(note(4)).toContainText("Nota anulada", { timeout: 40_000 });

  // Without connection it keeps what it knew, and the note can be printed.
  await context.setOffline(true);
  await page.getByLabel("Estado").selectOption("Sincronizadas");
  await expect(note(1)).toContainText("Aceptada");
  await expect(note(1).getByRole("button", { name: "Reimprimir nota" })).toBeVisible();
});
