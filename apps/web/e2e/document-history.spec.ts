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

test("the customer gets a link to their boleta from the history", async ({ page }) => {
  await stubPrint(page);
  await signUpAndOnboard(page);
  const { tenantId } = await (await page.request.get("/api/v1/admin/me")).json();
  await setErp(page, tenantId, Date.now());
  await page.reload();
  await createSeller(page, "Rosa Seller");
  await activateThisDevice(page);
  await unlockPos(page, "Rosa Seller");
  await page.route("**/document/print", (route) => route.fulfill({ json: { status: "refused", reason: "No aún" } }));
  // Without connection to the server, the sale waits in the register.
  await page.route("**/api/v1/pos/sale-notes", (route) => route.abort());
  await addFreeItem(page, "Steel hinge", "11.80");
  const payment = await openPayment(page);
  await payment.getByText("Boleta", { exact: true }).click();
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(payment).toBeHidden();
  await page.getByRole("navigation", { name: "Caja" }).getByRole("link", { name: "Historial" }).click();
  await page.getByLabel("Estado").selectOption("Pendientes");
  const url = "http://localhost:3001/d/abc";
  const sellers: string[] = [];
  const answers: object[] = [
    { status: "unavailable" },
    { status: "pending" },
    { status: "ready", url },
    { status: "refused", reason: "Este comprobante tiene una anulación en curso, así que no se entrega." },
  ];
  let connected = true;
  await page.route("**/document/share", (route) => {
    if (!connected) return route.abort("internetdisconnected");
    sellers.push(route.request().postDataJSON().sellerId);
    return route.fulfill({ json: answers.shift() });
  });
  const send = page.getByRole("main").getByRole("button", { name: "Enviar boleta" });
  const dialog = page.getByRole("dialog", { name: "Boleta" });
  const create = dialog.getByRole("button", { name: "Crear enlace" });
  await send.click();
  await expect(dialog).toContainText("cuenta como entregada");
  expect(sellers).toEqual([]);

  // While the note is being sent it can be closed, and then no link is asked for.
  await page.unroute("**/api/v1/pos/sale-notes");
  await page.route("**/api/v1/pos/sale-notes", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await route.abort();
  });
  await create.click();
  await expect(dialog.getByRole("button", { name: "Creando…" })).toBeVisible();
  await dialog.getByRole("button", { name: "Cerrar" }).first().click();
  await expect(dialog).toBeHidden();
  await page.waitForTimeout(4000);
  expect(sellers).toEqual([]);
  await send.click();

  // Sent first. Its row leaves the list of pending ones, but not the dialog.
  await page.unroute("**/api/v1/pos/sale-notes");
  await create.click();
  await expect(dialog.getByRole("status")).toContainText("El ERP no respondió.");
  await expect(page.getByText("No hay notas con este estado.")).toBeVisible();
  await create.click();
  await expect(dialog.getByRole("status")).toContainText("Todavía no está lista.");
  await create.click();
  await expect(dialog.getByLabel("Enlace", { exact: true })).toHaveValue(url);
  await expect(dialog.getByRole("button", { name: "Copiar enlace" })).toBeVisible();
  await expect(create).toHaveCount(0);
  expect(new Set(sellers).size).toBe(1);
  await dialog.getByRole("button", { name: "Cerrar" }).first().click();
  await expect(dialog).toBeHidden();

  // They have it: Vender does not offer to print it any more.
  const nav = page.getByRole("navigation", { name: "Caja" });
  await nav.getByRole("link", { name: "Vender" }).click();
  await expect(page.getByRole("searchbox", { name: "Buscar producto" })).toBeVisible();
  await expect(page.getByRole("region", { name: /^Comprobante de la nota/ })).toHaveCount(0);
  await nav.getByRole("link", { name: "Historial" }).click();

  // The details keep their room beside the buttons, on a tablet held upright too.
  const size = page.viewportSize();
  await page.setViewportSize({ width: 768, height: 1024 });
  const details = page.getByRole("main").getByRole("listitem").locator("> div").first();
  expect((await details.boundingBox())?.width).toBeGreaterThanOrEqual(256);
  if (size) await page.setViewportSize(size);

  await page.getByLabel("Estado").selectOption("Todas");
  connected = false;
  await send.click();
  await create.click();
  await expect(dialog.getByRole("status")).toContainText("necesitas conexión");
  connected = true;
  await create.click();
  await expect(dialog.getByRole("status")).toContainText("anulación en curso");
  await expect(create).toBeDisabled();
  await dialog.getByRole("button", { name: "Cerrar" }).first().click();

  // Who gives it is always known.
  await page.reload();
  await send.click();
  await expect(dialog.getByRole("status")).toContainText("ingresa tu PIN");
  await expect(create).toBeDisabled();
  expect(sellers).toHaveLength(4);
});
