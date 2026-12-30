import { expect, type Page, test } from "@playwright/test";
import {
  activateThisDevice,
  addFreeItem,
  createSeller,
  expectNoteSynced,
  openAdminSection,
  openPayment,
  setErp,
  signUpAndOnboard,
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
