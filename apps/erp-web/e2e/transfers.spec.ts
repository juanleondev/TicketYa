import type { Page } from "@playwright/test";
import { expect, leaveUnsaved, type Tenant, test } from "./helpers";
import { openShop } from "./stock-data";

const pickBranch = (page: Page, label: string) => page.getByLabel("Sucursal", { exact: true }).selectOption({ label });
const rows = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
const search = (page: Page) => page.getByRole("combobox", { name: "Agregar producto" });

/** 100 nails and 10.5 tubes in Centro. */
async function stocked(tenant: Tenant) {
  const shop = await openShop(tenant);
  const nail = await shop.add("Clavo de acero", { sku: "CLA-1" });
  const tube = await shop.add("Tubo PVC", { sku: "TUB-1" });
  await shop.move(nail, shop.center.warehouseId, "purchase", "100");
  await shop.move(tube, shop.center.warehouseId, "purchase", "10.5");
  const send = async (lines: { productId: string; quantity: string }[]) => {
    const data = { fromWarehouseId: shop.center.warehouseId, toWarehouseId: shop.north.warehouseId, lines };
    const { transfer } = await tenant.write<{ transfer: { id: string } }>("POST", "/api/v1/stock-transfers", data);
    return transfer.id;
  };
  const quantityAt = async (productId: string, warehouseId: string) => {
    const { warehouses } = await tenant.read<{ warehouses: { warehouseId: string; quantity: string }[] }>(
      `/api/v1/stock/${productId}`,
    );
    return warehouses.find((row) => row.warehouseId === warehouseId)?.quantity;
  };
  return { ...shop, nail, tube, send, quantityAt };
}

test("one branch sends and the other receives, with what was missing in sight", async ({ page, tenant }) => {
  const { center, north, nail, tube, quantityAt } = await stocked(tenant);
  await tenant.signInAt([center.id], "warehouse");
  await page.goto("/inventory/stock");
  await page.getByRole("link", { name: "Traslados" }).click();
  await expect(page.getByText("Todavía no hay traslados")).toBeVisible();
  await page.getByRole("link", { name: "Nuevo traslado" }).click();
  // The only other warehouse is already chosen.
  await expect(page.getByLabel("Llega a")).toContainText("Norte, ");
  await search(page).pressSequentially("clavo");
  await page.getByRole("option", { name: /Clavo de acero/ }).click();
  await expect(page.getByLabel("Clavo de acero", { exact: true })).toBeFocused();
  await page.keyboard.type("20");
  await page.keyboard.press("Enter");
  // As a barcode reader: the whole code and Enter, before any answer.
  await search(page).fill("TUB-1");
  await search(page).press("Enter");
  await expect(page.getByLabel("Tubo PVC", { exact: true })).toBeFocused();
  await page.keyboard.type("2.5");
  await expect(page.getByText("Hay 10.5")).toBeVisible();
  await page.getByRole("button", { name: "Enviar traslado" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Traslado N.º 1" })).toBeVisible();
  await expect(page.getByText("En camino", { exact: true })).toBeVisible();
  await expect(page.getByText("Se recibe desde la sucursal Norte")).toBeVisible();
  await expect(page.getByRole("button", { name: "Recibir" })).toHaveCount(0);
  expect(await quantityAt(nail, center.warehouseId)).toBe("80.0000");

  await tenant.signInAt([north.id], "warehouse");
  await page.goto("/inventory/transfers");
  // The same user of the test, who worked in Centro.
  await pickBranch(page, "Norte");
  await page.getByRole("link", { name: "N.º 1" }).click();
  await expect(page.getByRole("button", { name: "Anular" })).toHaveCount(0);
  await page.getByRole("button", { name: "Recibir" }).click();
  await page.getByLabel("Clavo de acero", { exact: true }).fill("18");
  await expect(page.getByText("Faltó 2")).toBeVisible();
  const confirm = page.getByRole("button", { name: "Confirmar lo que llegó" });
  await confirm.click();
  await expect(page.getByText("Escribe qué pasó con lo que no coincide.")).toBeVisible();
  await page.getByLabel("¿Qué pasó con lo que no coincide?").fill("Se cayó una caja");
  await confirm.click();
  await expect(page.getByText("Recibido con diferencias")).toBeVisible();
  await expect(page.getByText("Se cayó una caja")).toBeVisible();
  expect(await quantityAt(nail, north.warehouseId)).toBe("18.0000");
  expect(await quantityAt(tube, north.warehouseId)).toBe("2.5000");

  // From the balance to the document, and back.
  await page.getByRole("link", { name: "Clavo de acero" }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).first()).toContainText(/Ajuste.*Traslado 1/);
  await page.getByRole("link", { name: "Traslado 1" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Traslado N.º 1" })).toBeVisible();
});

test("a transfer that never arrived is cancelled with a reason", async ({ page, tenant }) => {
  const { nail, center, send, quantityAt } = await stocked(tenant);
  const id = await send([{ productId: nail, quantity: "20" }]);
  await page.goto(`/inventory/transfers/${id}`);
  await page.getByRole("button", { name: "Anular" }).click();
  await page.getByLabel("Motivo").fill("Se mandó por error");
  await page.getByRole("button", { name: "Anular traslado" }).click();
  await expect(page.getByText("Anulado", { exact: true })).toBeVisible();
  await expect(page.getByText("Se mandó por error")).toBeVisible();
  await expect(page.getByRole("button", { name: "Anular" })).toHaveCount(0);
  expect(await quantityAt(nail, center.warehouseId)).toBe("100.0000");
});

test("says what is missing before sending, and keeps what was typed", async ({ page, tenant }) => {
  await stocked(tenant);
  await page.goto("/inventory/transfers/new");
  const send = page.getByRole("button", { name: "Enviar traslado" });
  await send.click();
  await expect(page.getByText("Agrega al menos un producto.")).toBeVisible();
  await search(page).fill("nada de esto");
  await expect(page.getByText("Ningún producto coincide.")).toBeVisible();
  await search(page).fill("CLA-1");
  await search(page).press("Enter");
  const quantity = page.getByLabel("Clavo de acero", { exact: true });
  await expect(quantity).toBeFocused();
  await quantity.fill("0");
  await send.click();
  await expect(page.getByText("Debe ser más de cero.")).toBeVisible();
  await quantity.fill("150");
  await expect(page.getByText("No alcanza: quedaría en -50.")).toBeVisible();
  // The same product again goes back to its line.
  await search(page).fill("CLA-1");
  await search(page).press("Enter");
  await expect(quantity).toBeFocused();
  await expect(quantity).toHaveValue("150");
  await tenant.write("PATCH", "/api/v1/company", { allowNegativeStock: false });
  await send.click();
  await expect(page.getByRole("alert").filter({ hasText: /stock/i })).toBeVisible();
  await expect(quantity).toHaveValue("150");
  await pickBranch(page, "Todas las sucursales");
  await expect(send).toBeDisabled();
  await page.getByRole("link", { name: "Stock" }).click();
  await leaveUnsaved(page);
  await expect(page).toHaveURL(/\/inventory\/stock$/);
});

test("sending again after losing the answer does not send twice", async ({ page, tenant }) => {
  await stocked(tenant);
  await page.goto("/inventory/transfers/new");
  await search(page).fill("CLA-1");
  await search(page).press("Enter");
  await expect(page.getByLabel("Clavo de acero", { exact: true })).toBeFocused();
  await page.keyboard.type("5");
  await page.route("**/api/v1/stock-transfers", async (route) => {
    await route.fetch();
    await route.abort();
  });
  const send = page.getByRole("button", { name: "Enviar traslado" });
  await send.click();
  await expect(page.getByText("No hay conexión con el servidor.")).toBeVisible();
  await page.unroute("**/api/v1/stock-transfers");
  await send.click();
  await expect(page.getByRole("heading", { level: 1, name: "Traslado N.º 1" })).toBeVisible();
  expect((await tenant.read<{ total: number }>("/api/v1/stock-transfers")).total).toBe(1);
});

test("filters by state and direction, and others only look", async ({ page, tenant }) => {
  const { nail, tube, north, send } = await stocked(tenant);
  await send([{ productId: nail, quantity: "1" }]);
  const cancelled = await send([{ productId: tube, quantity: "1" }]);
  await tenant.write("POST", `/api/v1/stock-transfers/${cancelled}/cancel`, { reason: "Error" });
  await tenant.signInAt([north.id], "sales");
  await page.goto("/inventory/transfers");
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByRole("link", { name: "Nuevo traslado" })).toHaveCount(0);
  await page.getByLabel("Estado", { exact: true }).selectOption({ label: "En camino" });
  await expect(rows(page)).toHaveCount(1);
  await page.getByLabel("Dirección", { exact: true }).selectOption({ label: "Salen de aquí" });
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await page.getByRole("link", { name: "N.º 1" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Traslado N.º 1" })).toBeVisible();
  await expect(page.getByText("En camino", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Recibir" })).toHaveCount(0);
  await page.goto("/inventory/transfers/new");
  await expect(page.getByText("No puedes enviar traslados")).toBeVisible();
  for (const id of ["00000000-0000-4000-8000-000000000000", "otro"]) {
    await page.goto(`/inventory/transfers/${id}`);
    await expect(page.getByText("No encontramos este traslado")).toBeVisible();
  }
});
