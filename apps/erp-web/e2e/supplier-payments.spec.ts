import type { Page } from "@playwright/test";
import type { SupplierPaymentResponse } from "@ticketya/erp-api/schemas/supplier-payments";
import { expect, type Tenant, test } from "./helpers";
import { dayAgo, display, openBuyer } from "./purchase-data";

const PAYABLES = "/purchases/payables";
const PAYMENTS = "/purchases/payments";
const rows = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
const heading = (page: Page, name: string | RegExp) => page.getByRole("heading", { level: 1, name });
const openButton = (page: Page) => page.getByRole("button", { name: "Registrar pago" });
const form = (page: Page) => {
  const dialog = page.getByRole("dialog", { name: "Registrar pago" });
  return {
    dialog,
    paid: dialog.getByLabel("Monto pagado"),
    method: dialog.getByLabel("Medio de pago"),
    send: dialog.getByRole("button", { name: "Registrar pago" }),
  };
};
/** Through the API, as someone else. */
const pay = (tenant: Tenant, supplierId: string, purchaseId: string, amount: string, change: object = {}) =>
  tenant.write<SupplierPaymentResponse>("POST", "/api/v1/supplier-payments", {
    ...{ supplierId, method: "transfer", purchases: [{ purchaseId, amount }] },
    ...change,
  });

test("one payment for two purchases, the first due first, and the owner voids it", async ({ page, tenant }) => {
  const { factory, buy } = await openBuyer(tenant);
  // 23.60 each.
  await buy({ number: "1", paymentTermDays: 30 });
  await buy({ number: "2", issueDate: dayAgo(12), paymentTermDays: 7 });
  await buy({ number: "3", supplierId: factory, paymentTermDays: 30 });
  await tenant.signIn("warehouse");
  await page.goto(PAYABLES);
  await expect(rows(page)).toHaveCount(3);
  await expect(page.getByText("Todavía no se registran los pagos")).toHaveCount(0);
  await openButton(page).click();
  const { dialog, paid, method, send } = form(page);
  await dialog.getByRole("button", { name: "Continuar" }).click();
  await expect(dialog.getByText("Elige el proveedor.")).toBeVisible();
  await dialog.getByLabel("Proveedor").fill("importadora");
  await page.getByRole("option", { name: /Importadora/ }).click();
  await dialog.getByRole("button", { name: "Continuar" }).click();
  await expect(dialog).toContainText(/Debes S\/\s*47\.20/);

  await send.click();
  await expect(dialog.getByText("Escribe cuánto pagaste.")).toBeVisible();
  await expect(dialog.getByText("Elige cómo pagaste.")).toBeVisible();
  await paid.fill("50");
  await expect(dialog.getByText(/Es más de lo que debes/)).toBeVisible();
  await paid.fill("30");
  const [first, second] = [dialog.getByLabel("Factura F001-2"), dialog.getByLabel("Factura F001-1")];
  await expect(first).toHaveValue("23.60");
  await expect(second).toHaveValue("6.40");
  // By hand: the total follows.
  await second.fill("10");
  await expect(paid).toHaveValue("33.60");
  await method.selectOption({ label: "Transferencia" });
  await dialog.getByLabel("N.º de operación").fill("BCP 0012");
  await dialog.getByLabel("Fecha del pago").fill(display(dayAgo(1)));
  await send.click();
  await expect(dialog).toBeHidden();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByRole("region", { name: "Totales" })).toContainText(/Debes en soles\s*S\/\s*37\.20/);

  await page.getByRole("link", { name: "Pagos" }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText(/Importadora Prueba S\.A\..*TransferenciaBCP 0012.*33\.60/);
  await page.getByRole("link", { name: display(dayAgo(1)) }).click();
  await expect(heading(page, /Pago de S\/\s*33\.60/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Compras pagadas" }).getByRole("row")).toHaveText([
    /Compra/,
    /Factura F001-2.*23\.60.*0\.00/,
    /Factura F001-1.*10\.00.*13\.60/,
  ]);
  await expect(page.getByRole("button", { name: "Anular pago" })).toHaveCount(0);

  await tenant.signIn("owner");
  await page.reload();
  await page.getByRole("button", { name: "Anular pago" }).click();
  const ask = page.getByRole("dialog");
  await ask.getByLabel("Motivo").fill("Era de otro proveedor");
  await ask.getByRole("button", { name: "Anular pago" }).click();
  await expect(ask).toBeHidden();
  await expect(page.getByText("Motivo: Era de otro proveedor.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Anular pago" })).toHaveCount(0);
  await page.getByRole("link", { name: "Factura F001-1" }).click();
  const payments = page.getByRole("region", { name: "Pagos" });
  await expect(payments).toContainText(/BCP 0012.*Anulado el .*: Era de otro proveedor.*S\/\s*10\.00/);
  await expect(page.getByRole("main")).toContainText(/Por pagar\s*S\/\s*23\.60/);
  await expect(page.getByRole("button", { name: "Anular", exact: true })).toBeVisible();
});

test("from the purchase, for all it owes, once although the answer is lost", async ({ page, tenant }) => {
  const { importer, buy } = await openBuyer(tenant);
  const { id } = await buy({ number: "1", paymentTermDays: 30 });
  await buy({ number: "2", paymentTermDays: 7 });
  await page.goto(`/purchases/${id}`);
  await openButton(page).click();
  const { dialog, paid, method, send } = form(page);
  await expect(paid).toHaveValue("23.60");
  await expect(dialog.getByLabel("Factura F001-1")).toHaveValue("23.60");
  await expect(dialog.getByLabel("Factura F001-2")).toHaveValue("");
  // It is still for this one, though the other is due before.
  await paid.fill("20");
  await expect(dialog.getByLabel("Factura F001-1")).toHaveValue("20.00");
  await expect(dialog.getByLabel("Factura F001-2")).toHaveValue("");
  await method.selectOption({ label: "Efectivo" });
  await expect(dialog.getByLabel("N.º de operación")).toHaveCount(0);
  await page.route(
    "**/api/v1/supplier-payments",
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await send.click();
  await expect(dialog.getByRole("alert")).toContainText("No hay conexión con el servidor");
  // Corrected before sending it again: it is still the same payment.
  await dialog.getByLabel("Factura F001-1").fill("21");
  await send.click();
  await expect(dialog.getByRole("alert")).toContainText("Este pago ya se registró");
  await dialog.getByLabel("Factura F001-1").fill("20");
  await send.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("main")).toContainText(/Por pagar\s*S\/\s*3\.60/);
  await expect(page.getByRole("region", { name: "Pagos" }).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByText("primero el dueño debe anular sus pagos")).toBeVisible();
  await expect(page.getByRole("button", { name: "Anular", exact: true })).toHaveCount(0);

  // Someone else pays it meanwhile: the form stays, because this one was not saved.
  await openButton(page).click();
  await method.selectOption({ label: "Tarjeta" });
  await pay(tenant, importer, id, "3.6");
  await send.click();
  await expect(dialog.getByRole("alert")).toContainText("La compra F001-1 ya no tiene deuda.");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: "Salir sin guardar" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("region", { name: "Pagos" }).getByRole("listitem")).toHaveCount(2);
  await expect(openButton(page)).toHaveCount(0);
});

test("one payment for each branch and currency, also of a closed branch", async ({ page, tenant }) => {
  const { north, nail, buy } = await openBuyer(tenant);
  await tenant.write("PUT", `/api/v1/exchange-rates/${dayAgo(0)}`, { buy: "3.7", sell: "3.75" });
  await buy({ paymentTermDays: 10 });
  await buy({ paymentTermDays: 20, currency: "USD" });
  await buy({ paymentTermDays: 30, warehouseId: north.warehouseId });
  // It closes without stock, and what it bought is still owed.
  await tenant.write("POST", "/api/v1/stock-adjustments", {
    ...{ warehouseId: north.warehouseId, reason: "Cierre" },
    lines: [{ productId: nail, quantity: "-10" }],
  });
  await tenant.write("PATCH", `/api/v1/branches/${north.id}`, { active: false });
  await page.goto(PAYABLES);
  await openButton(page).click();
  const { dialog, paid, method, send } = form(page);
  const choose = async (text: string) => {
    await dialog.getByLabel("Proveedor").fill(text);
    await page.getByRole("option", { name: new RegExp(text, "i") }).click();
    await dialog.getByRole("button", { name: "Continuar" }).click();
  };
  await choose("fábrica");
  await expect(dialog.getByRole("alert")).toContainText("No le debes nada en");
  await choose("importadora");
  const account = dialog.getByLabel("Qué deuda pagas");
  await expect(account.getByRole("option")).toHaveText([/Centro, Soles/, /Centro, Dólares: US\$/, /Norte, Soles/]);
  await account.selectOption({ index: 2 });
  await paid.fill("23.60");
  await method.selectOption({ label: "Billetera digital" });
  await send.click();
  await expect(dialog).toBeHidden();
  await page.getByRole("link", { name: "Pagos" }).click();
  await expect(rows(page)).toContainText([/Norte.*Importadora.*Billetera digital.*23\.60/]);
  // Without scrolling sideways.
  const table = await page.locator('[data-slot="table-container"]').boundingBox();
  const amount = await rows(page).last().getByRole("cell").last().boundingBox();
  expect((amount?.x ?? 0) + (amount?.width ?? 0)).toBeLessThanOrEqual((table?.x ?? 0) + (table?.width ?? 0) + 1);
  await page.getByLabel("Estado", { exact: true }).selectOption({ label: "Anulados" });
  await expect(page.getByText("No hay resultados")).toBeVisible();
});

test("paid or voided by someone else with the page open", async ({ page, tenant }) => {
  const { importer, buy } = await openBuyer(tenant);
  const paidOne = await buy({ number: "1", paymentTermDays: 30 });
  const voided = await buy({ number: "2", paymentTermDays: 30 });
  await page.goto(`/purchases/${paidOne.id}`);
  await expect(openButton(page)).toBeVisible();
  await pay(tenant, importer, paidOne.id, "23.6");
  await openButton(page).click();
  // Not the form for the other purchase.
  await expect(page.getByText("Esta compra ya no tiene deuda.")).toBeVisible();
  await expect(openButton(page)).toHaveCount(0);

  await page.goto(`/purchases/${voided.id}`);
  await openButton(page).click();
  const { dialog, method, send } = form(page);
  await method.selectOption({ label: "Efectivo" });
  await tenant.write("POST", `/api/v1/purchases/${voided.id}/void`, { reason: "Duplicada" });
  await send.click();
  await expect(dialog.getByRole("alert")).toContainText("La compra F001-2 está anulada.");
  await expect(page.getByText("Esta compra está anulada")).toBeVisible();
  await expect(dialog).toBeVisible();
});

test("goods returned after paying: the supplier gives the money back", async ({ page, tenant }) => {
  const { buy } = await openBuyer(tenant);
  const { id, lines } = await buy({ payment: { method: "cash" } });
  await tenant.write("POST", `/api/v1/purchases/${id}/credit-notes`, {
    ...{ series: "FC01", number: "1", issueDate: dayAgo(0) },
    lines: lines.map((line) => ({ purchaseLineId: line.id, quantity: "5" })),
  });
  await tenant.signIn("warehouse");
  await page.goto(`/purchases/${id}`);
  const main = page.getByRole("main");
  await expect(main).toContainText(/Tu proveedor te debe\s*S\/\s*11\.80/);
  await expect(openButton(page)).toHaveCount(0);
  const open = page.getByRole("button", { name: "Registrar reembolso" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Registrar reembolso" });
  const amount = dialog.getByLabel("Monto que te devolvió");
  const send = dialog.getByRole("button", { name: "Registrar reembolso" });
  await expect(amount).toHaveValue("11.80");
  await amount.fill("12");
  await send.click();
  await expect(dialog.getByText(/Es más de lo que te debe/)).toBeVisible();
  await expect(dialog.getByText("Elige cómo te lo devolvió.")).toBeVisible();
  await amount.fill("10");
  await dialog.getByLabel("Medio de pago").selectOption({ label: "Transferencia" });
  await dialog.getByLabel("N.º de operación").fill("BCP 9");
  await page.route(
    "**/api/v1/purchases/*/refunds",
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await send.click();
  await expect(dialog.getByRole("alert")).toContainText("No hay conexión con el servidor");
  await send.click();
  await expect(dialog).toBeHidden();
  const refunds = page.getByRole("region", { name: "Reembolsos del proveedor" });
  await expect(refunds.getByRole("listitem")).toHaveText([/Transferencia · BCP 9.*10\.00/]);
  await expect(main).toContainText(/Tu proveedor te debe\s*S\/\s*1\.80/);
  await expect(refunds.getByRole("button")).toHaveCount(0);

  await tenant.signIn("owner");
  await page.reload();
  // What the refund rests on stays while it counts.
  await page.getByRole("button", { name: "Anular nota" }).click();
  const ask = page.getByRole("dialog");
  await ask.getByLabel("Motivo").fill("Mal digitada");
  await ask.getByRole("button", { name: /^Anular/ }).click();
  await expect(ask.getByRole("alert")).toContainText("El dueño debe anular ese reembolso primero.");
  await ask.getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: "Salir sin guardar" }).click();
  await refunds.getByRole("button", { name: "Anular reembolso" }).click();
  await ask.getByLabel("Motivo").fill("No llegó");
  await ask.getByRole("button", { name: "Anular reembolso" }).click();
  await expect(ask).toBeHidden();
  await expect(refunds.getByRole("listitem")).toHaveText([/Anulado el .*: No llegó/]);
  await expect(main).toContainText(/Tu proveedor te debe\s*S\/\s*11\.80/);
  await expect(open).toBeVisible();
});

test("who sees the payments, without any, and after a failure", async ({ page, tenant }) => {
  const { importer, buy } = await openBuyer(tenant);
  await page.goto(PAYMENTS);
  await expect(page.getByText("Todavía no hay pagos en Centro")).toBeVisible();
  const { id } = await buy({ paymentTermDays: 30 });
  const { payment } = await pay(tenant, importer, id, "10");
  for (const wrong of ["x", "01900000-0000-7000-8000-00000000ffff"]) {
    await page.goto(`${PAYMENTS}/${wrong}`);
    await expect(page.getByText("No encontramos este pago")).toBeVisible();
  }
  await tenant.signIn("accountant");
  await page.goto(`${PAYMENTS}/${payment.id}`);
  await expect(heading(page, /Pago de S\/\s*10\.00/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Anular pago" })).toHaveCount(0);
  for (const path of [PAYABLES, `/purchases/${id}`]) {
    await page.goto(path);
    await expect(page.getByText(/23\.60|13\.60/).first()).toBeVisible();
    await expect(openButton(page)).toHaveCount(0);
  }
  await tenant.signIn("sales");
  for (const path of [PAYMENTS, `${PAYMENTS}/${payment.id}`]) {
    await page.goto(path);
    await expect(page.getByText("No tienes acceso a las compras")).toBeVisible();
  }
  await tenant.signIn("owner");
  await page.route("**/api/v1/supplier-payments/*", (route) => route.abort());
  await page.goto(`${PAYMENTS}/${payment.id}`);
  await expect(page.getByText("No hay conexión con el servidor. Revisa tu internet.")).toBeVisible({ timeout: 15_000 });
  await page.unroute("**/api/v1/supplier-payments/*");
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(heading(page, /Pago de/)).toBeVisible();
});
