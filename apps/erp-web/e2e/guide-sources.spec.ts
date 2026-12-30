import type { Page } from "@playwright/test";
import {
  chooseCustomer,
  chooseTruck,
  dialogOf,
  guidesOf,
  issue,
  issued,
  readGuide,
  ready,
  review,
  tomorrow,
} from "./guide-data";
import { expect, type Tenant, test } from "./helpers";

async function sell(tenant: Tenant, data: object) {
  const path = "/api/v1/sales-documents";
  const payment = { condition: "cash", payments: [{ method: "cash" }] };
  return (await tenant.write<{ document: { id: string } }>("POST", path, { type: "factura", payment, ...data }))
    .document.id;
}
const nails = (page: Page) => page.getByLabel("Cantidad de Clavo de acero");

test("sends a factura in two guides, and never more than it sold", async ({ page, tenant }) => {
  const { nail, customer, center, quantityOf } = await ready(tenant);
  const lines = [
    { productId: nail, quantity: "10", unitPrice: "5" },
    { description: "Arena a granel", unit: "NIU", quantity: "1", unitPrice: "20" },
  ];
  const id = await sell(tenant, { branchId: center.id, customerId: customer, lines });
  expect(await quantityOf()).toBe("90.0000");
  await page.goto(`/sales/${id}`);
  await page.getByRole("link", { name: "Emitir guía" }).click();
  await expect(page.getByText("De la factura F001-1 · Constructora Prueba S.A.C.")).toBeVisible();
  // Whoever bought it receives it, and only what was sold travels.
  await expect(page.getByRole("button", { name: "Cambiar" })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Agregar producto" })).toHaveCount(0);
  await expect(page.getByText("fuera de tu catálogo: Arena a granel. Si viaja")).toBeVisible();
  await expect(page.getByLabel("Llega a")).toHaveValue("Av. Uno 1");
  await expect(nails(page)).toHaveValue("10");
  // One removed by mistake comes back.
  await page.getByRole("button", { name: "Quitar Clavo de acero" }).click();
  await page.getByRole("button", { name: "Clavo de acero" }).click();
  await expect(nails(page)).toBeFocused();
  await expect(nails(page)).toHaveValue("10");
  await nails(page).fill("11");
  await chooseTruck(page);
  await page.getByLabel("Bultos").fill("2");
  await review(page);
  await expect(page.getByText("Quedan 10 por enviar.")).toBeVisible();
  await expect(nails(page)).toBeFocused();
  await nails(page).fill("6");
  await review(page);
  await expect(dialogOf(page)).toContainText("Venta, F001-1");
  await expect(dialogOf(page)).toContainText("No cambia: ya salió");
  await issue(page);
  await expect(issued(page)).toContainText("Guía T001-1 emitida");
  expect(await quantityOf()).toBe("90.0000");
  const [first] = await guidesOf(tenant);
  expect(await readGuide(tenant, first)).toMatchObject({
    salesDocument: { id },
    movesStock: false,
    lines: [{ productId: nail, quantity: "6.0000" }],
  });

  // The next one starts with the rest.
  await page.getByRole("region").getByRole("link", { name: "Volver al comprobante" }).click();
  await page.getByRole("link", { name: "Emitir guía" }).click();
  await expect(nails(page)).toHaveValue("4");
});

test("a boleta without a customer asks for whom, and once all was sent nothing is left", async ({ page, tenant }) => {
  const { nail, center } = await ready(tenant);
  const lines = [{ productId: nail, quantity: "2", unitPrice: "5" }];
  const id = await sell(tenant, { branchId: center.id, type: "boleta", lines });
  await page.goto(`/sales/${id}/guide`);
  await expect(page.getByText("De la boleta B001-1 · Sin datos del cliente")).toBeVisible();
  await chooseCustomer(page);
  await chooseTruck(page);
  await page.getByLabel("Bultos").fill("1");
  await review(page);
  await issue(page);
  await expect(issued(page)).toContainText("Guía T001-1 emitida");
  await page.goto(`/sales/${id}/guide`);
  await expect(page.getByText("No queda nada por enviar")).toBeVisible();
});

test("when somebody else sends a part first, it says how much is left", async ({ page, tenant }) => {
  const { nail, customer, center } = await ready(tenant);
  const lines = [{ productId: nail, quantity: "10", unitPrice: "5" }];
  const id = await sell(tenant, { branchId: center.id, customerId: customer, lines });
  await page.goto(`/sales/${id}/guide`);
  await chooseTruck(page);
  await page.getByLabel("Bultos").fill("1");
  await review(page);
  await tenant.write("POST", "/api/v1/despatch-guides", {
    ...{ branchId: center.id, recipientId: customer, reason: { kind: "sale" }, salesDocumentId: id },
    ...{ transportDate: tomorrow(), transport: { kind: "private_light" }, grossWeight: { value: "1" }, packages: 1 },
    destination: { address: "Jr. Dos 2", ubigeo: "150101" },
    lines: [{ productId: nail, quantity: "6" }],
  });
  await issue(page);
  await expect(dialogOf(page).getByRole("alert")).toContainText("quedan 4");
  await dialogOf(page).getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByText("Por enviar: 4")).toBeVisible();
  await expect(page.getByText("Quedan 4 por enviar.")).toBeVisible();
  await nails(page).fill("4");
  await review(page);
  await issue(page);
  await expect(issued(page)).toContainText("Guía T001-2 emitida");
});

test("who may issue it, and from which branch", async ({ page, tenant }) => {
  const { nail, customer, center, north } = await ready(tenant);
  const lines = [{ productId: nail, quantity: "2", unitPrice: "5" }];
  const id = await sell(tenant, { branchId: center.id, customerId: customer, lines });
  await tenant.signIn("accountant");
  await page.goto(`/sales/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: "Factura F001-1" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Emitir guía" })).toHaveCount(0);
  await page.goto(`/sales/${id}/guide`);
  await expect(page.getByText("Tu rol no emite guías")).toBeVisible();
  await tenant.signInAt([north.id], "sales");
  await page.reload();
  await expect(page.getByText("No encontramos este comprobante")).toBeVisible();
  await page.goto("/sales/no-es-un-id/guide");
  await expect(page.getByText("No encontramos este comprobante")).toBeVisible();
});

/** 10 nails on their way from Centro to Norte. */
async function sendNails(tenant: Tenant) {
  const shop = await ready(tenant);
  const { transfer } = await tenant.write<{ transfer: { id: string } }>("POST", "/api/v1/stock-transfers", {
    fromWarehouseId: shop.center.warehouseId,
    toWarehouseId: shop.north.warehouseId,
    lines: [{ productId: shop.nail, quantity: "10" }],
  });
  return { ...shop, path: `/inventory/transfers/${transfer.id}` };
}

test("a transfer on its way gets its guide, and only one", async ({ page, tenant }) => {
  const { path, nail, center, quantityOf } = await sendNails(tenant);
  await tenant.signInAt([center.id], "warehouse");
  await page.goto(path);
  await page.getByRole("link", { name: "Emitir guía" }).click();
  await expect(page.getByRole("list", { name: "Productos de la guía" })).toContainText("Clavo de acero");
  await review(page);
  await expect(page.getByText("Elige al chofer.")).toBeVisible();
  await chooseTruck(page);
  await page.getByLabel("Bultos").fill("1");

  // The answer is lost, and trying again shows the same one.
  await page.route(
    "**/api/v1/stock-transfers/*/guide",
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await review(page);
  await expect(dialogOf(page)).toContainText("Traslado N.º 1");
  await issue(page);
  await expect(dialogOf(page).getByRole("alert")).toContainText("No hay conexión con el servidor.");
  await issue(page);
  await expect(issued(page)).toContainText("Guía T001-1 emitida");
  const guides = await guidesOf(tenant);
  expect(guides).toHaveLength(1);
  expect(await readGuide(tenant, guides[0])).toMatchObject({
    reason: { kind: "branch_transfer" },
    transfer: { number: 1 },
    destination: { address: "Jr. Norte 200" },
    lines: [{ productId: nail, quantity: "10.0000" }],
  });
  // All of the business: what is on the road is still counted apart.
  expect(await quantityOf()).toBe("90.0000");

  await page.getByRole("region").getByRole("link", { name: "Volver al traslado" }).click();
  await expect(page.getByText("T001-1", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Emitir guía" })).toHaveCount(0);
  await page.goto(`${path}/guide`);
  await expect(page.getByText("Ya tiene la guía T001-1")).toBeVisible();
});

test("a transfer that got its guide meanwhile lets the user leave", async ({ page, tenant }) => {
  const { path } = await sendNails(tenant);
  await page.goto(`${path}/guide`);
  await chooseTruck(page);
  await page.getByLabel("Bultos").fill("1");
  await review(page);
  await tenant.write("POST", `/api/v1/stock-transfers/${path.split("/").at(-1)}/guide`, {
    ...{ transportDate: tomorrow(), transport: { kind: "private_light" }, grossWeight: { value: "1" }, packages: 1 },
  });
  await issue(page);
  await expect(page.getByText("Ya tiene la guía T001-1")).toBeVisible();
  await page.getByRole("link", { name: "Volver al traslado" }).click();
  await expect(page.getByRole("link", { name: "T001-1" })).toBeVisible();
});

test("the guide of a transfer is of the warehouse that sends it", async ({ page, tenant }) => {
  const { path, north } = await sendNails(tenant);
  await tenant.signInAt([north.id], "warehouse");
  await page.goto(path);
  await expect(page.getByRole("button", { name: "Recibir" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Emitir guía" })).toHaveCount(0);
  await page.goto(`${path}/guide`);
  await expect(page.getByText("Vuelve a la sucursal Centro para emitirla.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Revisar y emitir" })).toBeDisabled();
  await tenant.signIn("sales");
  await page.reload();
  await expect(page.getByText("Solo el almacén emite la guía de un traslado")).toBeVisible();
});
