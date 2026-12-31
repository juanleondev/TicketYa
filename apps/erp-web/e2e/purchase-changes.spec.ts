import type { Page } from "@playwright/test";
import type { PurchaseResponse } from "@ticketya/erp-api/schemas/purchases";
import { expect, type Tenant, test } from "./helpers";
import { dayAgo, display, openBuyer } from "./purchase-data";

const main = (page: Page) => page.getByRole("main");
const field = (page: Page, label: string) => main(page).getByLabel(label, { exact: true });
const button = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name });
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const note = (page: Page, code: string) => page.getByRole("listitem", { name: `Nota ${code}` });
const OFFLINE = "No hay conexión con el servidor. Revisa tu internet.";
const read = async (tenant: Tenant, id: string) =>
  (await tenant.read<PurchaseResponse>(`/api/v1/purchases/${id}`)).purchase;

async function openNote(page: Page, id: string) {
  await page.goto(`/purchases/${id}`);
  await page.getByRole("link", { name: "Registrar nota de crédito" }).click();
  await expect(field(page, "Serie")).toBeFocused();
}

/** Its document, with the keyboard: it ends in the first product. */
async function document(page: Page, number: string) {
  for (const text of ["fc01", number, display(dayAgo(0)), ""]) {
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
  }
}

const giveBack = (tenant: Tenant, id: string, lineId: string, quantity: string, number = "1") =>
  tenant.write<PurchaseResponse>("POST", `/api/v1/purchases/${id}/credit-notes`, {
    ...{ series: "FC01", number, issueDate: dayAgo(0) },
    lines: [{ purchaseLineId: lineId, quantity }],
  });

test("registers a credit note with the keyboard, and voids it", async ({ page, tenant }) => {
  const { buy, add, nail } = await openBuyer(tenant);
  const hammer = await add("Martillo de prueba");
  const { id } = await buy({
    lines: [
      { productId: nail, quantity: "10", unitCost: "2" },
      { productId: hammer, quantity: "4", unitCost: "15.5" },
    ],
  });
  await openNote(page, id);
  await document(page, "0007");
  await expect(field(page, "Cantidad de Clavo de acero 2 pulgadas")).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.type("1");
  await expect(field(page, "Total")).toHaveAttribute("placeholder", "18.29");
  for (let step = 0; step < 3; step++) await page.keyboard.press("Enter");
  await expect(button(page, "Registrar nota de crédito")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Factura F001-1")).toBeVisible();
  await expect(note(page, "FC01-7")).toContainText("1 Caja · Martillo de prueba");
  await expect(page.getByText("Devuelto: 1")).toBeVisible();
  // 96.76 of the purchase without 18.29.
  await expect(main(page)).toContainText(/Por pagarS\/\s78\.47/);
  await expect(button(page, "Anular")).toHaveCount(0);
  await expect(page.getByText("Para anular la compra, primero anula sus notas.")).toBeVisible();
  // Going back does not open the form again.
  await page.goBack();
  await expect(heading(page, "Factura F001-1")).toBeVisible();

  await button(page, "Anular nota").click();
  const ask = dialog(page, "¿Anular la nota de crédito?");
  await ask.getByLabel("Motivo").fill("a");
  await ask.getByRole("button", { name: "Anular" }).click();
  await expect(ask.getByText("Escribe el motivo, con 3 letras o más.")).toBeVisible();
  await ask.getByLabel("Motivo").fill("Se quedó el martillo");
  await ask.getByRole("button", { name: "Anular" }).click();
  await expect(ask).toHaveCount(0);
  await expect(note(page, "FC01-7")).toContainText("Se quedó el martillo");
  await expect(main(page)).toContainText(/Por pagarS\/\s96\.76/);
  await expect(button(page, "Anular")).toBeVisible();
  const { creditNotes, payable } = await read(tenant, id);
  expect(creditNotes).toMatchObject([{ total: "18.29", voidReason: "Se quedó el martillo" }]);
  expect(payable?.balance).toBe("96.76");
});

test("says what is wrong in a credit note before sending it", async ({ page, tenant }) => {
  const { buy } = await openBuyer(tenant);
  const { id, lines } = await buy({ issueDate: dayAgo(2), receivedDate: dayAgo(1) });
  await giveBack(tenant, id, lines[0]?.id ?? "", "4");
  await openNote(page, id);
  const quantity = field(page, "Cantidad de Clavo de acero 2 pulgadas");
  await button(page, "Registrar nota de crédito").click();
  await expect(field(page, "Serie")).toBeFocused();
  await expect(page.getByText("Escribe cuánto devuelves de un producto.")).toBeVisible();
  await field(page, "Serie").fill("FC01");
  await field(page, "Número").fill("1");
  await field(page, "Fecha de emisión").fill(display(dayAgo(3)));
  await field(page, "Fecha de salida").fill(display(dayAgo(2)));
  await quantity.fill("7");
  await expect(page.getByText("Quedan 6.", { exact: true })).toBeVisible();
  await expect(page.getByText("No puede ser anterior a la compra.")).toBeVisible();
  await expect(page.getByText("No puede ser anterior al ingreso.")).toBeVisible();
  await field(page, "Fecha de emisión").fill(display(dayAgo(0)));
  await field(page, "Fecha de salida").fill("");
  await button(page, "Devolver todo").click();
  await expect(quantity).toHaveValue("6");
  await field(page, "IGV incluido").fill("3");
  await expect(page.getByText("No coincide con el calculado, 2.16. Revisa las cantidades.")).toBeVisible();
  await field(page, "IGV incluido").fill("2.15");
  await button(page, "Registrar nota de crédito").click();
  await expect(page.getByText("Esta nota de crédito del proveedor ya está registrada.")).toBeVisible();
  await field(page, "Número").fill("2");
  await button(page, "Registrar nota de crédito").click();
  await expect(note(page, "FC01-2")).toBeVisible();
  expect((await read(tenant, id)).creditNotes[1]).toMatchObject({ base: "12.01", igv: "2.15", total: "14.16" });
  // Nothing is left.
  await expect(page.getByRole("link", { name: "Registrar nota de crédito" })).toHaveCount(0);
  await page.goto(`/purchases/${id}/credit-note`);
  await expect(page.getByText("No hay nada que devolver")).toBeVisible();
});

test("a credit note whose answer was lost is not registered twice", async ({ page, tenant }) => {
  const { buy } = await openBuyer(tenant);
  const { id } = await buy();
  await openNote(page, id);
  await document(page, "5");
  await page.keyboard.type("3");
  // Leaving asks first.
  await page.getByRole("link", { name: "Volver a la compra" }).click();
  await page.getByRole("button", { name: "Seguir editando" }).click();
  const route = `**/api/v1/purchases/${id}/credit-notes`;
  await page.route(route, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await button(page, "Registrar nota de crédito").click();
  await expect(page.getByText(OFFLINE)).toBeVisible();
  await page.unroute(route);
  // Something changed since: it says that the first one was saved.
  await field(page, "Número").fill("6");
  await button(page, "Registrar nota de crédito").click();
  await expect(page.getByText("Esta nota ya se guardó con lo que escribiste antes.")).toBeVisible();
  await field(page, "Número").fill("5");
  await button(page, "Registrar nota de crédito").click();
  await expect(note(page, "FC01-5")).toBeVisible();
  expect((await read(tenant, id)).creditNotes).toHaveLength(1);
});

test("asks whether a count was made without what went back", async ({ page, tenant }) => {
  const { buy, nail, center } = await openBuyer(tenant);
  const { id } = await buy({ issueDate: dayAgo(1), receivedDate: dayAgo(1) });
  const { count } = await tenant.write<{ count: { id: string } }>("POST", "/api/v1/stock-counts", {
    warehouseId: center.warehouseId,
  });
  // The 4 of the credit note were not there anymore.
  await tenant.write("PUT", `/api/v1/stock-counts/${count.id}/lines`, { lines: [{ productId: nail, quantity: "6" }] });
  await tenant.write("POST", `/api/v1/stock-counts/${count.id}/apply`);
  await openNote(page, id);
  await document(page, "5");
  await page.keyboard.type("4");
  await button(page, "Registrar nota de crédito").click();
  const ask = dialog(page, "¿Ya habían salido cuando los contaron?");
  await expect(ask.getByText(/Conteo N.º 1/)).toBeVisible();
  await ask.getByLabel("Sí, ya había salido").check();
  const route = `**/api/v1/purchases/${id}/credit-notes`;
  await page.route(route, async (route) => {
    await route.fetch();
    await route.abort();
  });
  const answered = page.waitForRequest((request) => /\/credit-notes$/.test(request.url()));
  await ask.getByRole("button", { name: "Registrar" }).click();
  // Left empty, but the answer is about that day, also if it comes after midnight.
  expect((await answered).postDataJSON()).toMatchObject({ returnedDate: dayAgo(0) });
  await expect(ask.getByText(OFFLINE)).toBeVisible();
  await page.unroute(route);
  // The keyboard is still in the question, so Enter sends the same answer again.
  await expect(ask.getByRole("button", { name: "Registrar" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(note(page, "FC01-5")).toBeVisible();
  const { warehouses } = await tenant.read<{ warehouses: { quantity: string }[] }>(`/api/v1/stock/${nail}`);
  expect(warehouses.map(({ quantity }) => Number(quantity)).filter(Boolean)).toEqual([6]);
});

test("voids a purchase once, and says what stock went below zero", async ({ page, tenant }) => {
  const { buy, nail, center } = await openBuyer(tenant);
  const { id } = await buy();
  await tenant.write("POST", "/api/v1/stock-adjustments", {
    warehouseId: center.warehouseId,
    reason: "Oxidados",
    lines: [{ productId: nail, quantity: "-3" }],
  });
  await page.goto(`/purchases/${id}`);
  await button(page, "Anular").click();
  const ask = dialog(page, "¿Anular la compra?");
  await ask.getByLabel("Motivo").fill("Mal digitada");
  const route = `**/api/v1/purchases/${id}/void`;
  await page.route(route, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await ask.getByRole("button", { name: "Anular" }).click();
  await expect(ask.getByText(OFFLINE)).toBeVisible();
  await page.unroute(route);
  await ask.getByRole("button", { name: "Anular" }).click();
  await expect(page.getByText("Esta compra está anulada")).toBeVisible();
  await expect(page.getByText("Clavo de acero 2 pulgadas: -3")).toBeVisible();
  // It is still there after looking at the product.
  await main(page).getByRole("link", { name: "Clavo de acero 2 pulgadas" }).click();
  await expect(page).toHaveURL(/\/inventory\/stock\//);
  await page.goBack();
  await expect(page.getByText("Clavo de acero 2 pulgadas: -3")).toBeVisible();
  await expect(button(page, "Anular")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Registrar nota de crédito" })).toHaveCount(0);
  expect(await read(tenant, id)).toMatchObject({ status: "void", voidReason: "Mal digitada" });
  await page.getByRole("link", { name: "Compras" }).first().click();
  await expect(page.getByRole("table").getByText("Anulada")).toBeVisible();
});

test("deletes a draft and keeps it in the history", async ({ page, tenant }) => {
  const { buy } = await openBuyer(tenant);
  const { id } = await buy({ draft: true });
  await page.goto(`/purchases/${id}`);
  await button(page, "Eliminar").click();
  await dialog(page, "¿Eliminar el borrador?").getByRole("button", { name: "Eliminar" }).click();
  await expect(page.getByText("Este borrador está eliminado")).toBeVisible();
  await expect(button(page, "Eliminar")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Continuar" })).toHaveCount(0);
  expect((await read(tenant, id)).deletedAt).not.toBeNull();
});

test("the accountant only looks", async ({ page, tenant }) => {
  const { buy } = await openBuyer(tenant);
  const { id, lines } = await buy();
  await giveBack(tenant, id, lines[0]?.id ?? "", "4");
  await tenant.signIn("accountant");
  await page.goto(`/purchases/${id}`);
  await expect(note(page, "FC01-1")).toBeVisible();
  for (const name of ["Anular", "Anular nota"]) await expect(button(page, name)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Registrar nota de crédito" })).toHaveCount(0);
  await page.goto(`/purchases/${id}/credit-note`);
  await expect(page.getByText("No puedes registrar notas")).toBeVisible();
});
