import { expect, type Page, test } from "@playwright/test";
import {
  activateThisDevice,
  addFreeItem,
  createSeller,
  expectNoteSynced,
  openAdminSection,
  openPayment,
  printCalls,
  setErp,
  signUpAndOnboard,
  sql,
  stubPrint,
  unlockPos,
} from "./helpers";

const RUC = "20100070970";

async function setup(page: Page, seller: string) {
  await stubPrint(page);
  await signUpAndOnboard(page);
  const { tenantId } = await (await page.request.get("/api/v1/admin/me")).json();
  await setErp(page, tenantId, Date.now());
  // The panel asks once a minute whether the business has the ERP.
  await page.reload();
  await createSeller(page, seller);
  return tenantId as string;
}

const openRegister = (page: Page) =>
  page.getByRole("navigation", { name: "Caja" }).getByRole("link", { name: "Vender" }).click();

test("a seller asks for a boleta or a factura, also offline, and the admin sees it", async ({ page, context }) => {
  await setup(page, "Rosa Seller");
  await openAdminSection(page, "Cajas");
  const initial = page.getByLabel("Documento con que empieza Caja 1");
  await expect(initial).toHaveValue("none");
  await initial.selectOption("Boleta");
  await expect(page.getByText("Caja 1 empezará en: Boleta.")).toBeVisible();
  await page.reload();
  await expect(initial).toHaveValue("boleta");
  await activateThisDevice(page);
  await unlockPos(page, "Rosa Seller");

  await context.setOffline(true);
  await addFreeItem(page, "Cordless drill", "700.00");
  let payment = await openPayment(page);
  const issue = () => payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(payment.getByRole("radio", { name: "Boleta" })).toBeChecked();
  await expect(payment.getByText("Los datos del cliente son opcionales hasta S/ 700.")).toBeVisible();
  await issue();
  await expect(page.getByText("Nota NV01-00000001 emitida")).toBeVisible();
  await expect(page.locator("body")).toContainText("Boleta solicitada. Número de esta nota: NV01-00000001");

  // One céntimo more needs the customer.
  await addFreeItem(page, "Angle grinder", "700.01");
  payment = await openPayment(page);
  await issue();
  await expect(payment.getByText("Una boleta de más de S/ 700 necesita el documento del cliente.")).toBeVisible();
  await expect(payment.getByLabel("Número")).toBeFocused();
  await payment.getByLabel("Número").fill("45678912");
  await payment.getByLabel("Nombre o razón social").fill("Ana Ruiz");
  // Enter must not charge: the payment has not been looked at yet.
  await payment.getByLabel("Nombre o razón social").press("Enter");
  await expect(payment.getByRole("button", { name: "Emitir nota de venta" })).toBeEnabled();
  await expect(page.getByText("Nota NV01-00000002 emitida")).toHaveCount(0);
  await issue();
  await expect(page.getByText("Nota NV01-00000002 emitida")).toBeVisible();

  await addFreeItem(page, "Steel hinge", "12.00");
  payment = await openPayment(page);
  await payment.getByText("Factura", { exact: true }).click();
  await payment.getByLabel("RUC").fill("20100070971");
  // Pointed out as soon as it is complete, before charging.
  await expect(payment.getByText("Este RUC no es válido. Revisa los números.")).toBeVisible();
  await payment.getByLabel("Razón social").fill("Comercial Prueba SAC");
  await issue();
  await expect(payment).toBeVisible();
  // Closing to change the sale does not lose what was typed.
  await payment.getByRole("button", { name: "Cancelar" }).click();
  payment = await openPayment(page);
  await expect(payment.getByLabel("Razón social")).toHaveValue("Comercial Prueba SAC");
  await payment.getByLabel("RUC").fill(RUC);
  await issue();
  await expect(page.getByText("Nota NV01-00000003 emitida")).toBeVisible();

  // The next sale starts again with the register's default and without that customer.
  await addFreeItem(page, "Paint brush", "5.00");
  payment = await openPayment(page);
  await expect(payment.getByRole("radio", { name: "Boleta" })).toBeChecked();
  await expect(payment.getByLabel("Número")).toHaveValue("");
  await payment.getByText("Solo nota de venta", { exact: true }).click();
  await issue();
  await expect(page.getByText("Nota NV01-00000004 emitida")).toBeVisible();

  await context.setOffline(false);
  await expectNoteSynced(page, "NV01-00000004");
  const note = (number: number) => page.getByRole("listitem").filter({ hasText: `NV01-0000000${number}` });
  await expect(note(1)).toContainText("Boleta pedida");
  await expect(note(3)).toContainText("Factura pedida");
  await expect(note(4)).not.toContainText("pedida");

  await page.goto("/admin");
  await page
    .getByRole("row", { name: /NV01-00000003/ })
    .getByRole("button", { name: "Ver detalle" })
    .click();
  const detail = page.getByRole("dialog");
  await expect(detail).toContainText("Factura pedida");
  await expect(detail).toContainText(`Comercial Prueba SAC (RUC ${RUC})`);
});

test("a business that stops having the ERP keeps its sales and sells as before", async ({ page, context }) => {
  const tenantId = await setup(page, "Luis Seller");
  await activateThisDevice(page);
  await unlockPos(page, "Luis Seller");
  await context.setOffline(true);
  await addFreeItem(page, "Steel hinge", "12.00");
  let payment = await openPayment(page);
  // Without a default, a sale asks for nothing on its own.
  await expect(payment.getByRole("radio", { name: "Solo nota de venta" })).toBeChecked();
  // Another product scanned by mistake with the dialog open: digits and Enter must not charge.
  await page.keyboard.type("7750000000017");
  await page.keyboard.press("Enter");
  await expect(payment.getByRole("button", { name: "Emitir nota de venta" })).toBeEnabled();
  await expect(payment.getByRole("radio", { name: "Solo nota de venta" })).toBeFocused();
  await payment.getByText("Boleta", { exact: true }).click();
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(page.getByText("Nota NV01-00000001 emitida")).toBeVisible();

  await setErp(page, tenantId, null);
  await context.setOffline(false);
  await expectNoteSynced(page, "NV01-00000001");
  await openRegister(page);
  await addFreeItem(page, "Paint brush", "5.00");
  payment = await openPayment(page);
  await expect(payment.getByText("¿Qué documento pide el cliente?")).toHaveCount(0);
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(page.getByText("Nota NV01-00000002 emitida")).toBeVisible();

  await page.goto("/admin");
  await page
    .getByRole("row", { name: /NV01-00000001/ })
    .getByRole("button", { name: "Ver detalle" })
    .click();
  await expect(page.getByRole("dialog")).toContainText("Boleta pedida");
  await page.keyboard.press("Escape");
  await openAdminSection(page, "Cajas");
  await expect(page.getByRole("row", { name: /Caja 1/ })).toBeVisible();
  await expect(page.getByText("Empieza en")).toHaveCount(0);
});

test("a RUC or DNI fills in the name when there is connection, and never gets in the way", async ({
  page,
  context,
}) => {
  await setup(page, "Rosa Seller");
  await activateThisDevice(page);
  await unlockPos(page, "Rosa Seller");
  // The ERP is not running here: this is what it would answer.
  const asked: string[] = [];
  let answer: object = { status: "found", name: "PERSONA DE PRUEBA 912" };
  await page.route("**/api/v1/pos/customer-name", async (route) => {
    asked.push(route.request().postDataJSON().docNumber);
    await route.fulfill({ json: answer });
  });
  await addFreeItem(page, "Steel hinge", "12.00");
  const payment = await openPayment(page);
  await payment.getByText("Boleta", { exact: true }).click();
  const number = payment.getByLabel("Número");
  const name = payment.getByLabel("Nombre o razón social");
  await number.pressSequentially("45678912", { delay: 30 });
  await expect(name).toHaveValue("PERSONA DE PRUEBA 912");
  // The seller may empty it, to type another one.
  await name.fill("");
  await page.waitForTimeout(800);
  await expect(name).toHaveValue("");
  await name.fill("Ana Ruiz");
  // One typed by hand is not touched, nor asked for.
  await number.fill("45678913");
  await page.waitForTimeout(800);
  await expect(name).toHaveValue("Ana Ruiz");
  expect(asked).toEqual(["45678912"]);

  // The name of the previous number does not stay with the new one, and nobody has this one.
  await name.fill("");
  await number.fill("45678912");
  await expect(name).toHaveValue("PERSONA DE PRUEBA 912");
  answer = { status: "not_found" };
  await number.fill("45678404");
  await expect(name).toHaveValue("");
  await expect(payment.getByText("No encontramos este número.")).toBeVisible();
  expect(asked).toEqual(["45678912", "45678404"]);
  // It stays longer than the longest wait for an answer.
  await page.waitForTimeout(7000);
  await expect(payment.getByText("No encontramos este número.")).toBeVisible();

  // The seller starts to type the name, sees the wrong digit, and empties it.
  answer = { status: "found", name: "PERSONA DE PRUEBA 914" };
  await name.fill("Ana");
  await number.fill("45678914");
  await name.fill("");
  await expect(name).toHaveValue("PERSONA DE PRUEBA 914");

  answer = { status: "found", name: "EMPRESA DE PRUEBA 097 S.A.C." };
  await payment.getByText("Factura", { exact: true }).click();
  await payment.getByLabel("RUC").fill("20100070971");
  await payment.getByLabel("RUC").fill(RUC);
  await expect(payment.getByLabel("Razón social")).toHaveValue("EMPRESA DE PRUEBA 097 S.A.C.");
  expect(asked.slice(2)).toEqual(["45678914", RUC]);

  // Offline it is typed, as always, and the sale goes on.
  await context.setOffline(true);
  await payment.getByLabel("RUC").fill("20999999019");
  await expect(payment.getByLabel("Razón social")).toHaveValue("");
  await payment.getByLabel("Razón social").fill("Comercial Prueba SAC");
  await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
  await expect(page.getByText("Nota NV01-00000001 emitida")).toBeVisible();
  expect(asked).toHaveLength(4);

  // An answer that does not come does not stop the sale, and does not write over the seller.
  await context.setOffline(false);
  await page.unroute("**/api/v1/pos/customer-name");
  await page.route("**/api/v1/pos/customer-name", () => {
    asked.push("slow");
  });
  await addFreeItem(page, "Paint brush", "5.00");
  await page.getByRole("button", { name: "Agregar cliente (opcional)" }).click();
  const customer = page.getByRole("dialog", { name: "Cliente" });
  await customer.getByLabel("Número").fill("45678915");
  await expect.poll(() => asked.length).toBe(5);
  const customerName = customer.getByLabel("Nombre o razón social");
  await expect(customerName).toHaveAttribute("placeholder", "Buscando el nombre…");
  await context.setOffline(true);
  await expect(customerName).not.toHaveAttribute("placeholder", /./);
  await context.setOffline(false);
  await expect.poll(() => asked.length).toBe(6);
  await customerName.fill("Luis Soto");
  await customer.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText("Luis Soto")).toBeVisible();

  // A name found before can be emptied after opening the fields again.
  await page.getByRole("button", { name: /Luis Soto/ }).click();
  await customerName.fill("");
  await customer.getByLabel("Número").fill("45678912");
  await expect(customerName).toHaveValue("PERSONA DE PRUEBA 912");
  await customer.getByRole("button", { name: "Guardar" }).click();
  await page.getByRole("button", { name: /PERSONA DE PRUEBA 912/ }).click();
  await customerName.fill("");
  await page.waitForTimeout(800);
  await expect(customerName).toHaveValue("");
});

const PAPER = {
  ...{ id: "0197f0e0-0000-7000-8000-000000000001", type: "boleta", series: "B001", number: 7 },
  issuedAt: "2026-12-30T15:04:00.000Z",
  issuer: { ruc: "20123456789", name: "Prueba S.A.C.", address: "Av. Uno 1" },
  customer: null,
  lines: [{ description: "Steel hinge", quantity: "1.0000", unitName: "Unidad", unitPrice: "12", total: "12.00" }],
  ...{ taxed: "10.17", exempt: "0.00", unaffected: "0.00", igvPercentage: "18.00", igv: "1.83", total: "12.00" },
  words: "SON DOCE CON 00/100 SOLES",
  hash: "abc=",
  qrText: "20123456789|03|B001|7|1.83|12.00|2026-12-30|0|-|abc=",
};

test("the panel shows the number and the state that the ERP gave each document", async ({ page }) => {
  const tenantId = await setup(page, "Rosa Seller");
  await activateThisDevice(page);
  await unlockPos(page, "Rosa Seller");
  for (const [index, price] of ["12.00", "8.00"].entries()) {
    await addFreeItem(page, "Steel hinge", price);
    const payment = await openPayment(page);
    await payment.getByText("Boleta", { exact: true }).click();
    await payment.getByRole("button", { name: "Emitir nota de venta" }).click();
    await expect(page.getByText(`Nota NV01-0000000${index + 1} emitida`)).toBeVisible();
  }
  await expectNoteSynced(page, "NV01-00000002");

  await page.goto("/admin");
  const row = (number: number) => page.getByRole("row", { name: new RegExp(`NV01-0000000${number}`) });
  await expect(row(1)).toContainText("Boleta pedida");
  // The ERP is not running here: this is what it would have saved.
  const { saleNotes } = await (await page.request.get("/api/v1/admin/sale-notes")).json();
  const say = (number: number, change: { number: number | null; state: string; reason: string | null }) => {
    const { id } = saleNotes.find((note: { number: number }) => note.number === number);
    const series = change.number === null ? null : "B001";
    const document = {
      id,
      type: "boleta",
      series,
      pdfPath: null,
      total: 1200,
      qrText: null,
      issuedAt: null,
      ...change,
    };
    const status = JSON.stringify({ saleNoteId: id, revision: number, document, void: null, creditNotes: [] });
    return sql(
      page,
      `INSERT INTO sale_document (sale_note_id, tenant_id, revision, state, status, created_at, updated_at) VALUES ('${id}', '${tenantId}', ${number}, '${change.state}', '${status}', 0, 0)`,
    );
  };
  await say(1, { number: 7, state: "accepted", reason: null });
  await say(2, { number: null, state: "in_review", reason: "Falta el nombre del cliente." });
  await page.reload();
  await expect(row(1)).toContainText("B001-00000007");
  await expect(row(1)).toContainText("Aceptada");
  await expect(row(2)).toContainText("Por revisar");
  await page.getByLabel("Boleta o factura").selectOption("Por revisar o rechazadas");
  await expect(row(1)).toHaveCount(0);
  await row(2).getByRole("button", { name: "Ver detalle" }).click();
  const detail = page.getByRole("dialog");
  await expect(detail.getByRole("region", { name: "Comprobante" })).toContainText("Falta el nombre del cliente.");
  await detail.getByRole("button", { name: "Cerrar" }).first().click();

  // The paper: seen first, and given only when it is printed. What the ERP answers is made up.
  const asked: { preview: boolean }[] = [];
  let answer: object = { status: "pending" };
  await page.route("**/api/v1/admin/sale-notes/*/document/print", async (route) => {
    asked.push(route.request().postDataJSON());
    await route.fulfill({ json: answer });
  });
  await page.getByLabel("Boleta o factura").selectOption("Aceptadas");
  await expect(row(2)).toHaveCount(0);
  await row(1).getByRole("button", { name: "Ver detalle" }).click();
  await detail.getByRole("button", { name: "Ver o imprimir" }).click();
  const paper = page.getByRole("dialog", { name: "Boleta B001-00000007" });
  await expect(paper).toContainText("Todavía no está listo");
  await expect(paper.getByRole("button", { name: "Imprimir" })).toBeDisabled();
  answer = { status: "ready", document: PAPER };
  await expect(paper).toContainText("SON DOCE CON 00/100 SOLES");
  await expect(paper.getByRole("img", { name: "Código QR del comprobante" })).toBeVisible();
  expect(asked.every(({ preview }) => preview)).toBe(true);
  expect(await printCalls(page)).toBe(0);
  await paper.getByRole("button", { name: "Imprimir" }).click();
  await expect.poll(() => printCalls(page)).toBe(1);
  expect(asked.at(-1)).toEqual({ preview: false });
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".pos-print-area")).toContainText("B001-7");
  await expect(paper).toBeHidden();
  await page.emulateMedia({ media: "screen" });
  // A browser that does not open the dialog after a slow answer: one more touch, without giving it again.
  await page.evaluate(() => {
    const print = window.print;
    window.print = () => {
      window.print = print;
    };
  });
  await paper.getByRole("button", { name: "Imprimir" }).click();
  await expect(paper.getByRole("button", { name: "Imprimir ahora" })).toBeVisible();
  expect(await printCalls(page)).toBe(1);
  const before = asked.length;
  await paper.getByRole("button", { name: "Imprimir ahora" }).click();
  await expect.poll(() => printCalls(page)).toBe(2);
  expect(asked).toHaveLength(before);
  // A link for the customer, only when someone asks for it.
  const url = "http://localhost:3001/d/abc";
  let shares = 0;
  await page.route("**/api/v1/admin/sale-notes/*/document/share", async (route) => {
    shares++;
    await route.fulfill({ json: shares === 1 ? { status: "unavailable" } : { status: "ready", url } });
  });
  await paper.getByRole("button", { name: "Crear enlace" }).click();
  await expect(page.getByText("El ERP no respondió.")).toBeVisible();
  await paper.getByRole("button", { name: "Crear enlace" }).click();
  await expect(paper.getByLabel("Enlace", { exact: true })).toHaveValue(url);
  await expect(paper.getByRole("button", { name: "Copiar enlace" })).toBeVisible();
  await expect(paper.getByRole("button", { name: "Crear enlace" })).toHaveCount(0);

  // Voided meanwhile in the ERP.
  answer = { status: "refused", reason: "Este comprobante tiene una anulación en curso, así que no se entrega." };
  await paper.getByRole("button", { name: "Imprimir" }).click();
  await expect(paper.getByRole("status")).toContainText("anulación en curso");
  await expect(paper.getByLabel("Enlace", { exact: true })).toHaveCount(0);
  await expect(paper.getByRole("button", { name: "Imprimir" })).toBeDisabled();
  expect(await printCalls(page)).toBe(2);
  await paper.getByRole("button", { name: "Cerrar" }).first().click();
  await expect(page.locator(".pos-print-area")).toHaveCount(0);
  await detail.getByRole("button", { name: "Cerrar" }).first().click();

  // Voided here: the document is still valid until the ERP says otherwise.
  await row(1).getByRole("button", { name: "Ver detalle" }).click();
  await detail.getByRole("button", { name: "Anular nota" }).click();
  await detail.getByLabel("Motivo de la anulación").fill("El cliente se arrepintió");
  await detail.getByRole("button", { name: "Confirmar anulación" }).click();
  await expect(detail.getByRole("region", { name: "Comprobante" })).toContainText(
    "La boleta B001-00000007 sigue vigente en SUNAT hasta que termine su anulación en el ERP.",
  );
  // The ERP answers that it needs someone.
  const reason = "SUNAT no aceptó la nota de crédito de esta anulación.";
  await sql(
    page,
    `UPDATE sale_document SET revision = 9, status = json_set(status, '$.revision', 9, '$.void', json('${JSON.stringify({ requestId: null, state: "pending", reason })}')) WHERE tenant_id = '${tenantId}' AND revision = 1`,
  );
  await page.reload();
  await row(1).getByRole("button", { name: "Ver detalle" }).click();
  await expect(detail.getByRole("region", { name: "Comprobante" })).toContainText(reason);
});
