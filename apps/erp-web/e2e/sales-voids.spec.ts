import type { Page } from "@playwright/test";
import { openShopWithCredit } from "./debt-data";
import { expect, type Tenant, test } from "./helpers";

type Document = { status: string; void: { status: string } | null };
const read = async (tenant: Tenant, id: string) =>
  (await tenant.read<{ document: Document }>(`/api/v1/sales-documents/${id}`)).document;
const main = (page: Page) => page.getByRole("main");
const ask = (page: Page) => main(page).getByRole("button", { name: "Anular", exact: true });
const dialog = (page: Page) => page.getByRole("dialog", { name: /¿Anular la/ });
const progress = (page: Page) => page.getByRole("region", { name: "Anulación" });
const history = (page: Page) => page.getByRole("list", { name: "Historial de la anulación" });
const goOn = (page: Page) => progress(page).getByRole("button", { name: /Intentar ahora/ });
const SENT = { timeout: 20_000 };

/** A factura on credit of 3 nails at S/ 10, that the fake SUNAT accepts. */
async function setUp(tenant: Tenant) {
  const shop = await openShopWithCredit(tenant);
  const nail = await shop.add("Clavo de acero", { sku: "CLA-2", listPrice: "10" });
  await shop.move(nail, shop.center.warehouseId, "adjustment", "50");
  const customer = await shop.addCustomer("Constructora Peñón S.A.");
  const lines = [{ productId: nail, quantity: "3", unitPrice: "10" }];
  const accepted = async (more: object = {}) => {
    const { id } = await shop.sell(customer.id, "0", { lines, ...more });
    await expect.poll(async () => (await read(tenant, id)).status, SENT).toBe("accepted");
    return id;
  };
  return { ...shop, customer, accepted };
}

async function fill(page: Page, reason: string, goods: string | null = "No, nunca salieron") {
  await ask(page).click();
  await dialog(page).getByLabel("Motivo").fill(reason);
  if (goods) await dialog(page).getByLabel(goods).check();
  await dialog(page).getByRole("checkbox").check();
}
const confirm = (page: Page) => dialog(page).getByRole("button", { name: "Pedir anulación" }).click();

test("asks to void a factura, and follows it until SUNAT does it", async ({ page, tenant }) => {
  const { accepted } = await setUp(tenant);
  const id = await accepted();
  await page.goto(`/sales/${id}`);
  await expect(main(page)).toContainText("Se puede anularHasta el");
  await ask(page).click();
  await expect(dialog(page)).toContainText("Los productos vuelven al stock.");
  await expect(dialog(page)).toContainText(/deja de deberte S\/\s30\.00/);
  // Nothing is assumed: without each answer it is not sent.
  await dialog(page).getByLabel("Motivo").fill("Error en el RUC");
  await confirm(page);
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByLabel("No, nunca salieron").check();
  await confirm(page);
  expect((await read(tenant, id)).void).toBeNull();
  await dialog(page).getByRole("checkbox").check();
  await confirm(page);
  await expect(dialog(page)).toHaveCount(0);

  await expect(progress(page)).toContainText("Anulación en curso");
  await expect(progress(page)).toContainText("Motivo: Error en el RUC");
  await expect(ask(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Imprimir/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Crear enlace" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Nota de crédito" })).toHaveCount(0);
  await expect(page.getByText("Aceptado", { exact: true })).toBeVisible();
  await expect(history(page)).toContainText("SUNAT la recibió y la está revisando", SENT);
  await goOn(page).click();
  await expect(progress(page)).toContainText("SUNAT lo anuló", SENT);
  await expect(page.getByText("Anulado", { exact: true })).toBeVisible();
  // The rest of the page learns it too.
  await expect(page.getByText("Sin deuda")).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "Clavo de acero" }).filter({ hasText: "50" })).toBeVisible();
  await expect(goOn(page)).toHaveCount(0);
});

test("one that SUNAT refuses stays valid, and can be asked for again", async ({ page, tenant }) => {
  const { accepted } = await setUp(tenant);
  const lines = [{ description: "Corte [sunat:refused]", unit: "ZZ", quantity: "1", unitPrice: "20" }];
  const payment = { condition: "cash", payments: [{ method: "cash" }] };
  const id = await accepted({ type: "boleta", lines, payment });
  await page.goto(`/sales/${id}`);
  await ask(page).click();
  // Only a service: there is nothing to ask about.
  await expect(dialog(page).getByRole("radio")).toHaveCount(0);
  await expect(dialog(page)).not.toContainText("vuelven al stock");
  await expect(dialog(page)).toContainText(/Queda por devolverle al cliente S\/\s20\.00/);
  await dialog(page).getByRole("button", { name: "Cancelar" }).click();
  await fill(page, "Error en el DNI", null);
  await confirm(page);
  await expect(history(page)).toContainText("la está revisando", SENT);
  await goOn(page).click();
  await expect(progress(page)).toContainText("SUNAT no aceptó la anulación", SENT);
  await expect(page.getByText("Aceptado", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Imprimir en 80 mm" })).toBeVisible();
  await fill(page, "Otra vez", null);
  await confirm(page);
  await expect(progress(page)).toContainText("Motivo: Otra vez");
});

test("a lost answer is not a second request", async ({ page, tenant }) => {
  const { accepted } = await setUp(tenant);
  const id = await accepted();
  await page.goto(`/sales/${id}`);
  await fill(page, "Error en el RUC", "Sí, y ya están de vuelta");
  const keys: (string | undefined)[] = [];
  await page.route("**/void", async (route) => {
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length > 1) return route.continue();
    await route.fetch();
    await route.abort();
  });
  await confirm(page);
  await expect(dialog(page).getByRole("alert")).toContainText("No hay conexión");
  await confirm(page);
  await expect(dialog(page)).toHaveCount(0);
  await expect(progress(page)).toContainText("Motivo: Error en el RUC");
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
});

test("not when the customer has it, after the last day, or for who may not", async ({ page, tenant }) => {
  const { accepted, accept, sellBefore, customer } = await setUp(tenant);
  const id = await accepted();
  await page.goto(`/sales/${id}`);
  await fill(page, "Error en el RUC");
  // Printed from another place while it was being written.
  await tenant.write("POST", `/api/v1/sales-documents/${id}/deliveries`, { method: "a4" });
  await confirm(page);
  await expect(dialog(page).getByRole("alert")).toContainText("ya se entregó al cliente");
  await dialog(page).getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: /Salir|Descartar/ }).click();
  await expect(main(page)).toContainText("Ya se entregó al cliente");
  await expect(main(page)).toContainText("Usa una nota de crédito.");
  await expect(ask(page)).toHaveCount(0);
  expect((await read(tenant, id)).void).toBeNull();

  const old = await sellBefore(8, customer.id, "100");
  await accept(old);
  await page.goto(`/sales/${old.id}`);
  await expect(main(page)).toContainText("Ya pasaron 7 días");
  await expect(ask(page)).toHaveCount(0);

  const credited = await accepted();
  await tenant.write("POST", `/api/v1/sales-documents/${credited}/credit-notes`, {
    ...{ reasonCode: "06", reason: "Devolvió todo", returnsGoods: true },
  });
  await page.goto(`/sales/${credited}`);
  await expect(main(page)).toContainText("Tiene una nota de crédito");
  await expect(ask(page)).toHaveCount(0);

  const asked = await accepted();
  await tenant.signIn("sales", "accountant");
  await page.goto(`/sales/${asked}`);
  await expect(page.getByText("Todavía no", { exact: true })).toBeVisible();
  await expect(ask(page)).toHaveCount(0);
  await expect(page.getByText("Se puede anular")).toHaveCount(0);
  await tenant.signIn("owner");
  await tenant.write("POST", `/api/v1/sales-documents/${asked}/void`, {
    ...{ reason: "Error en el RUC", notDelivered: true, goodsLeft: false },
  });
  await tenant.signIn("accountant");
  await page.reload();
  await expect(history(page)).toContainText("SUNAT la recibió", SENT);
  await expect(goOn(page)).toHaveCount(0);
  await tenant.signIn("warehouse");
  await page.reload();
  await expect(progress(page)).toContainText("Anulación en curso");
  await expect(history(page)).toHaveCount(0);
});

test("one that never left can be sent by hand, also after the sending was paused", async ({ page, tenant }) => {
  const { accepted } = await setUp(tenant);
  const id = await accepted();
  await tenant.write("POST", `/api/v1/sales-documents/${id}/void`, {
    ...{ reason: "Error en el RUC", notDelivered: true, goodsLeft: false },
  });
  let paused = true;
  // Its message was lost ten minutes ago, and the last call stopped the sending.
  await page.route(`**/sales-documents/${id}*`, async (route) => {
    const answer = await route.fetch();
    const { document } = await answer.json();
    const requestedAt = new Date(Date.now() - 600_000).toISOString();
    await route.fulfill({
      json: { document: { ...document, void: { ...document.void, status: "pending", requestedAt } } },
    });
  });
  await page.route("**/void/sending", async (route) => {
    const answer = await route.fetch();
    const { sending } = await answer.json();
    await route.fulfill({ json: { sending: { ...sending, status: "pending", attempts: [], paused } } });
  });
  await page.goto(`/sales/${id}`);
  await expect(progress(page)).toContainText("La enviaremos cuando se reanude el envío.");
  await expect(goOn(page)).toHaveCount(0);
  paused = false;
  await page.reload();
  await expect(progress(page)).toContainText("Todavía no se envía.");
  await expect(goOn(page)).toBeEnabled();
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
