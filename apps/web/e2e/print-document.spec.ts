import { expect, type Page, test } from "@playwright/test";
import {
  activateThisDevice,
  addFreeItem,
  createSeller,
  openPayment,
  printCalls,
  setErp,
  signUpAndOnboard,
  stubPrint,
  unlockPos,
} from "./helpers";

const DOCUMENT = {
  id: "0197f0e0-0000-7000-8000-000000000001",
  type: "boleta",
  series: "B001",
  number: 12,
  issuedAt: "2026-12-30T15:04:00.000Z",
  issuer: { ruc: "20123456789", name: "Prueba S.A.C.", address: "Av. Uno 1" },
  customer: null,
  lines: [{ description: "Steel hinge", quantity: "1.0000", unitName: "Unidad", unitPrice: "11.8", total: "11.80" }],
  ...{ taxed: "10.00", exempt: "0.00", unaffected: "0.00", igvPercentage: "18.00", igv: "1.80", total: "11.80" },
  words: "SON ONCE CON 80/100 SOLES",
  hash: "abc=",
  qrText: "20123456789|03|B001|12|1.80|11.80|2026-12-30|0|-|abc=",
};
const READY = { status: "ready", document: DOCUMENT };

/** The ERP does not run here, so what it answers is made up. Everything else is real. */
async function setup(page: Page, seller: string) {
  await stubPrint(page);
  await signUpAndOnboard(page);
  const { tenantId } = await (await page.request.get("/api/v1/admin/me")).json();
  await setErp(page, tenantId, Date.now());
  await page.reload();
  await createSeller(page, seller);
  await activateThisDevice(page);
  await unlockPos(page, seller);
  const erp = { answer: { status: "pending" } as object, asked: 0 };
  await page.route("**/api/v1/pos/sale-notes/*/document/print", async (route) => {
    erp.asked++;
    await route.fulfill({ json: erp.answer });
  });
  return erp;
}

async function sellWithBoleta(page: Page) {
  await addFreeItem(page, "Steel hinge", "11.80");
  const payment = await openPayment(page);
  await payment.getByText("Boleta", { exact: true }).click();
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(payment).toBeHidden();
}

const panel = (page: Page) => page.getByRole("region", { name: "Comprobante de la última venta" });
const paper = (page: Page) => page.locator(".pos-print-area");

test("the boleta is printed by itself after the sale, and again from the history", async ({ page }) => {
  const erp = await setup(page, "Rosa Seller");
  await sellWithBoleta(page);
  await expect(panel(page)).toContainText("Preparando la boleta");
  expect(await printCalls(page)).toBe(0);
  erp.answer = READY;
  await expect(panel(page)).toContainText("Boleta B001-12 lista");
  await expect.poll(() => printCalls(page)).toBe(1);
  await expect(paper(page)).toContainText("Boleta de venta electrónica");
  await expect(paper(page)).toContainText("Representación impresa de la boleta de venta electrónica.");
  await expect(paper(page).locator("svg")).toHaveCount(1);
  await expect(paper(page)).not.toContainText("no válido como comprobante");
  await panel(page).getByRole("button", { name: "Imprimir otra vez" }).click();
  await expect.poll(() => printCalls(page)).toBe(2);
  await panel(page).getByRole("button", { name: "Cerrar" }).click();
  await expect(panel(page)).toHaveCount(0);

  await page.getByRole("navigation", { name: "Caja" }).getByRole("link", { name: "Historial" }).click();
  const note = page.getByRole("listitem").filter({ hasText: "NV01-00000001" });
  await note.getByRole("button", { name: "Imprimir boleta" }).click();
  await expect.poll(() => printCalls(page)).toBe(3);
  await note.getByRole("button", { name: "Reimprimir nota" }).click();
  await expect.poll(() => printCalls(page)).toBe(4);
  await expect(paper(page)).toContainText("NOTA DE VENTA");

  for (const [answer, message] of [
    [{ status: "pending" }, "La boleta todavía no está lista."],
    [{ status: "unavailable" }, "El ERP no respondió."],
    [{ status: "refused", reason: "Esta venta está anulada." }, "Esta venta está anulada."],
  ] as const) {
    erp.answer = answer;
    await note.getByRole("button", { name: "Imprimir boleta" }).click();
    await expect(page.getByText(message)).toBeVisible();
  }
  expect(await printCalls(page)).toBe(4);
});

test("a slow ERP does not stop the next sale, nor prints in the middle of it", async ({ page }) => {
  const erp = await setup(page, "Luis Seller");
  await sellWithBoleta(page);
  await expect(panel(page)).toContainText("Preparando la boleta");
  await addFreeItem(page, "Paint brush", "5.00");
  erp.answer = READY;
  await expect(panel(page)).toContainText("Boleta B001-12 lista");
  expect(await printCalls(page)).toBe(0);
  await panel(page).getByRole("button", { name: "Imprimir boleta" }).click();
  await expect.poll(() => printCalls(page)).toBe(1);

  // The next one never comes: the seller has the note, and can ask again.
  erp.answer = { status: "unavailable" };
  const payment = await openPayment(page);
  await payment.getByText("Boleta", { exact: true }).click();
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(panel(page)).toContainText("La boleta todavía no está lista", { timeout: 25_000 });
  await panel(page).getByRole("button", { name: "Imprimir nota" }).click();
  await expect(paper(page)).toContainText("Boleta solicitada");
  await expect.poll(() => printCalls(page)).toBe(2);
  erp.answer = { status: "refused", reason: "No se pudo emitir. Falta el nombre del cliente." };
  await panel(page).getByRole("button", { name: "Intentar de nuevo" }).click();
  await expect(panel(page)).toContainText("Falta el nombre del cliente.");
  expect(await printCalls(page)).toBe(2);
});

test("without connection the note is printed, as always", async ({ page, context }) => {
  const erp = await setup(page, "Ana Seller");
  await context.setOffline(true);
  await sellWithBoleta(page);
  await expect.poll(() => printCalls(page)).toBe(1);
  await expect(paper(page)).toContainText("Boleta solicitada. Número de esta nota: NV01-00000001");
  await expect(panel(page)).toHaveCount(0);
  expect(erp.asked).toBe(0);
});
