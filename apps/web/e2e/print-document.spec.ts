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
  /** `given`: what the ERP would save as given to the customer. */
  const erp = { answer: { status: "pending" } as object, asked: 0, given: 0, delay: 0, sellerId: "" };
  await page.route("**/api/v1/pos/sale-notes/*/document/print", async (route) => {
    erp.asked++;
    erp.sellerId = route.request().postDataJSON().sellerId;
    const { type, series, number } = DOCUMENT;
    const check = erp.answer === READY && route.request().postDataJSON().onlyCheck;
    const json = check ? { status: "available", type, series, number } : erp.answer;
    if (json === READY) erp.given++;
    await new Promise((resolve) => setTimeout(resolve, erp.delay));
    await route.fulfill({ json });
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

const panel = (page: Page, number = 1) =>
  page.getByRole("region", { name: `Comprobante de la nota NV01-0000000${number}` });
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

  // The button does not keep the focus: a scanner ends with Enter, which would press it again.
  await expect(page.getByRole("searchbox", { name: "Buscar producto" })).toBeFocused();

  // The next one never comes, so its customer takes the note, and the seller can ask again.
  erp.answer = { status: "unavailable" };
  const payment = await openPayment(page);
  await payment.getByText("Boleta", { exact: true }).click();
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  // The first one is already on paper.
  await expect(panel(page)).toHaveCount(0);
  await expect(panel(page, 2)).toContainText("La boleta todavía no está lista", { timeout: 25_000 });
  await expect(panel(page, 2)).toContainText("Se imprimió la nota.");
  await expect.poll(() => printCalls(page)).toBe(2);
  await expect(paper(page)).toContainText("Boleta solicitada");
  erp.answer = { status: "refused", reason: "No se pudo emitir. Falta el nombre del cliente." };
  await panel(page, 2).getByRole("button", { name: "Intentar de nuevo" }).click();
  await expect(panel(page, 2)).toContainText("Falta el nombre del cliente.");
  expect(await printCalls(page)).toBe(2);
});

test("a boleta is not lost in another screen, nor with the next sale", async ({ page }) => {
  const erp = await setup(page, "Eva Seller");
  const goTo = (name: string) =>
    page.getByRole("navigation", { name: "Caja" }).getByRole("link", { name, exact: true }).click();
  await sellWithBoleta(page);
  await goTo("Historial");
  await expect(page.getByRole("heading", { level: 1, name: "Historial de notas" })).toBeVisible();
  erp.answer = READY;
  await expect.poll(() => printCalls(page)).toBe(1);
  await expect(paper(page)).toContainText("Boleta de venta electrónica");
  await goTo("Vender");
  await expect(panel(page)).toContainText("Enviada a la impresora.");

  // It arrives while the seller types, and then another sale is made: it still waits for its customer.
  erp.answer = { status: "pending" };
  await sellWithBoleta(page);
  const search = page.getByRole("searchbox", { name: "Buscar producto" });
  await search.fill("Paint bru");
  erp.answer = READY;
  await expect(panel(page, 2)).toContainText("Imprímela cuando quieras.");
  expect(await printCalls(page)).toBe(1);
  // Nobody has it yet, so it can still be voided.
  expect(erp.given).toBe(1);
  await search.fill("");
  await addFreeItem(page, "Paint brush", "5.00");
  const payment = await openPayment(page);
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect.poll(() => printCalls(page)).toBe(2);
  await panel(page, 2).getByRole("button", { name: "Imprimir boleta" }).click();
  await expect.poll(() => printCalls(page)).toBe(3);
  expect(erp.given).toBe(2);

  // Asked for in the history, it does not open over the next sale.
  erp.delay = 3000;
  await goTo("Historial");
  const first = page.getByRole("listitem").filter({ hasText: "NV01-00000001" });
  await first.getByRole("button", { name: "Imprimir boleta" }).click();
  await goTo("Vender");
  await expect(panel(page)).toContainText("Imprímela cuando quieras.");
  expect(await printCalls(page)).toBe(3);
  await panel(page).getByRole("button", { name: "Imprimir boleta" }).click();
  await expect.poll(() => printCalls(page)).toBe(4);
  erp.delay = 0;

  // Without a seller, the history says what is missing.
  await page.getByRole("button", { name: "Cambiar vendedor" }).click();
  await goTo("Historial");
  await page
    .getByRole("listitem")
    .filter({ hasText: "NV01-00000001" })
    .getByRole("button", { name: "Imprimir boleta" })
    .click();
  await expect(page.getByText("ingresa tu PIN en Vender")).toBeVisible();
  expect(await printCalls(page)).toBe(4);
});

test("when the browser does not open the print dialog, nothing counts as printed", async ({ page }) => {
  const erp = await setup(page, "Ivo Seller");
  await sellWithBoleta(page);
  // As Safari does when nobody touched the page a moment ago.
  await page.evaluate(() => {
    const print = window.print;
    window.print = () => {};
    addEventListener("pointerdown", () => {
      window.print = print;
    });
  });
  erp.answer = READY;
  await expect(panel(page)).toContainText("Imprímela cuando quieras.");
  expect(await printCalls(page)).toBe(0);
  await panel(page).getByRole("button", { name: "Imprimir boleta" }).click();
  await expect(panel(page)).toContainText("Enviada a la impresora.");
  expect(await printCalls(page)).toBe(1);
  expect(erp.given).toBe(1);
});

test("a tap prints whatever the search has, and says who gives it", async ({ page }) => {
  const erp = await setup(page, "Alba Seller");
  await sellWithBoleta(page);
  const search = page.getByRole("searchbox", { name: "Buscar producto" });
  await search.fill("Paint bru");
  const seller = erp.sellerId;
  erp.answer = READY;
  await expect(panel(page)).toContainText("Imprímela cuando quieras.");
  await panel(page).getByRole("button", { name: "Imprimir boleta" }).click();
  await expect.poll(() => printCalls(page)).toBe(1);
  await expect(panel(page)).toContainText("Enviada a la impresora.");
  await expect(search).toHaveValue("Paint bru");
  await search.fill("");

  // Late, and printed from the history instead: Vender stops offering it.
  erp.answer = { status: "unavailable" };
  await sellWithBoleta(page);
  await expect(panel(page, 2)).toContainText("Podrás imprimir la boleta después", { timeout: 25_000 });
  erp.answer = READY;
  const nav = page.getByRole("navigation", { name: "Caja" });
  await nav.getByRole("link", { name: "Historial" }).click();
  await page
    .getByRole("listitem")
    .filter({ hasText: "NV01-00000002" })
    .getByRole("button", { name: "Imprimir boleta" })
    .click();
  await expect.poll(() => printCalls(page)).toBe(3);
  await nav.getByRole("link", { name: "Vender" }).click();
  await expect(search).toBeVisible();
  await expect(panel(page, 2)).toHaveCount(0);

  // Another seller takes over and gives the one that waits.
  erp.answer = { status: "pending" };
  await sellWithBoleta(page);
  await search.fill("Paint bru");
  erp.answer = READY;
  await expect(panel(page, 3)).toContainText("Imprímela cuando quieras.");
  const created = await page.evaluate(async () => {
    const body = JSON.stringify({ name: "Beto Seller", pin: "2580" });
    const headers = { "content-type": "application/json" };
    return (await fetch("/api/v1/admin/sellers", { method: "POST", headers, body })).status;
  });
  expect(created).toBe(201);
  await page.getByRole("button", { name: /Sincronizar/ }).click();
  await page.getByRole("button", { name: "Cambiar vendedor" }).click();
  await page.getByRole("button", { name: /Beto Seller/ }).click({ timeout: 60_000 });
  await unlockPos(page, "Beto Seller");
  await panel(page, 3).getByRole("button", { name: "Imprimir boleta" }).click();
  await expect.poll(() => printCalls(page)).toBe(4);
  expect(erp.sellerId).not.toBe(seller);
});

test("a panel closed before asking for the paper gives nothing", async ({ page }) => {
  const erp = await setup(page, "Uma Seller");
  await sellWithBoleta(page);
  await page.getByRole("searchbox", { name: "Buscar producto" }).fill("x");
  erp.answer = READY;
  await expect(panel(page)).toContainText("Imprímela cuando quieras.");
  await panel(page).getByRole("button", { name: "Cerrar" }).click();
  await expect(panel(page)).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Buscar producto" }).fill("");
  await page.waitForTimeout(1500);
  expect(erp.given).toBe(0);
});

test("when the network is there but the server does not answer, the note is printed", async ({ page }) => {
  await setup(page, "Noa Seller");
  await page.route("**/api/v1/pos/**", (route) => route.abort());
  await sellWithBoleta(page);
  await expect.poll(() => printCalls(page)).toBe(1);
  await expect(paper(page)).toContainText("Boleta solicitada");
  await expect(panel(page)).toContainText("Se imprimió la nota.");
});

test("the last sale of a deactivated register prints its note", async ({ page }) => {
  await setup(page, "Leo Seller");
  await addFreeItem(page, "Steel hinge", "11.80");
  await page.evaluate(async () => {
    const response = await fetch("/api/v1/admin/registers");
    const { registers } = (await response.json()) as { registers: { id: string }[] };
    await fetch(`/api/v1/admin/registers/${registers[0]?.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ active: false }),
    });
  });
  await page.getByRole("button", { name: /Sincronizar/ }).click();
  await expect(page.getByText("Termina esta venta.")).toBeVisible();
  const payment = await openPayment(page);
  await payment.getByText("Boleta", { exact: true }).click();
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect.poll(() => printCalls(page)).toBe(1);
  await expect(paper(page)).toContainText("Boleta solicitada");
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
