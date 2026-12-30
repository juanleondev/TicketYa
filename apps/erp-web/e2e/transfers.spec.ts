import type { Page } from "@playwright/test";
import { expect, leaveUnsaved, type Tenant, test } from "./helpers";
import { openShop } from "./stock-data";

const pickBranch = (page: Page, label: string) => page.getByLabel("Sucursal", { exact: true }).selectOption({ label });
const rows = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
const search = (page: Page) => page.getByRole("combobox", { name: "Agregar producto" });

/** As a barcode reader: the whole code and Enter, before any answer. */
async function scan(page: Page, code: string) {
  await search(page).focus();
  await page.keyboard.type(code);
  await page.keyboard.press("Enter");
  await expect(search(page)).toHaveValue("");
}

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
  await scan(page, "TUB-1");
  await page.getByLabel("Tubo PVC", { exact: true }).fill("2.5");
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
  await search(page).clear();
  await scan(page, "CLA-1");
  const quantity = page.getByLabel("Clavo de acero", { exact: true });
  await expect(quantity).toHaveValue("1");
  await quantity.fill("0");
  await send.click();
  await expect(page.getByText("Debe ser más de cero.")).toBeVisible();
  await quantity.fill("150");
  await expect(page.getByText("No alcanza: quedaría en -50.")).toBeVisible();
  await tenant.write("PATCH", "/api/v1/company", { allowNegativeStock: false });
  await send.click();
  await expect(page.getByRole("alert").filter({ hasText: /stock/i })).toBeVisible();
  await expect(quantity).toHaveValue("150");
  await pickBranch(page, "Norte");
  await expect(page.getByText("Vuelve a Centro para enviarlo.")).toBeVisible();
  await expect(page.getByLabel("Llega a")).toContainText("Norte, ");
  await expect(send).toBeDisabled();
  await pickBranch(page, "Todas las sucursales");
  await expect(send).toBeDisabled();
  await page.getByRole("link", { name: "Stock" }).click();
  await leaveUnsaved(page);
  await expect(page).toHaveURL(/\/inventory\/stock$/);
});

test("each reading of a code adds one, and one not found does not stop the reader", async ({ page, tenant }) => {
  const { add } = await stocked(tenant);
  await add("Clavo de madera");
  await page.goto("/inventory/transfers/new");
  await scan(page, "CLA-1");
  await scan(page, "TUB-1");
  await scan(page, "CLA-1");
  await expect(page.getByLabel("Clavo de acero", { exact: true })).toHaveValue("2");
  await expect(page.getByLabel("Tubo PVC", { exact: true })).toHaveValue("1");
  await page.keyboard.type("NOPE");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Ningún producto coincide.")).toBeVisible();
  // The next one replaces it, and it is still said.
  await scan(page, "TUB-1");
  await expect(page.getByLabel("Tubo PVC", { exact: true })).toHaveValue("2");
  await expect(page.getByText("Sin agregar: NOPE")).toBeVisible();
  await page.getByRole("button", { name: "Entendido" }).click();
  // Part of a code is not that code, however many times it is read.
  for (let time = 0; time < 2; time++) {
    await page.keyboard.type("CLA");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("option", { name: /acero/ })).toBeVisible();
  }
  await expect(page.getByLabel("Clavo de acero", { exact: true })).toHaveValue("2");
  await expect(page.getByText("Sin agregar: CLA, CLA", { exact: true })).toBeVisible();
  // With several, they choose.
  await page.keyboard.type("clavo");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("option")).toHaveCount(2);
  await page.getByRole("option", { name: /madera/ }).click();
  await expect(page.getByLabel("Clavo de madera", { exact: true })).toBeFocused();
  // It was chosen, so it is not missing.
  await expect(page.getByText("Sin agregar: CLA, CLA", { exact: true })).toBeVisible();
});

test("codes read faster than the answers are all added", async ({ page, tenant }) => {
  await stocked(tenant);
  await page.goto("/inventory/transfers/new");
  await page.route("**/api/v1/stock?*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.continue();
  });
  await search(page).focus();
  for (const code of ["CLA-1", "TUB-1", "NOPE", "CLA-1"]) {
    await page.keyboard.type(code);
    await page.keyboard.press("Enter");
  }
  await expect(page.getByLabel("Clavo de acero", { exact: true })).toHaveValue("2");
  await expect(page.getByLabel("Tubo PVC", { exact: true })).toHaveValue("1");
  await expect(page.getByText("Sin agregar: NOPE")).toBeVisible();
});

test("a name and Enter, without waiting for the list, leaves it to choose", async ({ page, tenant }) => {
  await stocked(tenant);
  await page.goto("/inventory/transfers/new");
  await search(page).focus();
  await page.keyboard.type("clavo");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("option", { name: /acero/ })).toBeVisible();
  await page.keyboard.press("Enter");
  const quantity = page.getByLabel("Clavo de acero", { exact: true });
  await expect(quantity).toBeFocused();
  await page.keyboard.type("20");
  await page.keyboard.press("Enter");
  await expect(quantity).toHaveValue("20");
  await expect(page.getByText("Sin agregar")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Nuevo traslado" })).toBeVisible();
});

test("a reading lost with the connection is still said when the code works later", async ({ page, tenant }) => {
  await stocked(tenant);
  await page.goto("/inventory/transfers/new");
  await page.route("**/api/v1/stock?*", (route) => route.abort());
  await search(page).focus();
  await page.keyboard.type("CLA-1");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Sin agregar: CLA-1")).toBeVisible();
  await page.unroute("**/api/v1/stock?*");
  await scan(page, "CLA-1");
  await expect(page.getByLabel("Clavo de acero", { exact: true })).toHaveValue("1");
  await expect(page.getByText("Sin agregar: CLA-1")).toBeVisible();
});

test("what was typed before choosing a branch can be sent from it", async ({ page, tenant }) => {
  await stocked(tenant);
  await page.goto("/inventory/transfers/new");
  await pickBranch(page, "Todas las sucursales");
  await page.reload();
  await scan(page, "CLA-1");
  await expect(page.getByLabel("Clavo de acero", { exact: true })).toHaveValue("1");
  await pickBranch(page, "Centro");
  await expect(page.getByText("Hay 100")).toBeVisible();
  await page.getByRole("button", { name: "Enviar traslado" }).click();
  await expect(page.getByRole("heading", { name: /^Traslado N/ })).toBeVisible();
});

test("does not send while a code is being looked up, and says what went below zero", async ({ page, tenant }) => {
  const { nail, center, move } = await stocked(tenant);
  await page.goto("/inventory/transfers/new");
  await scan(page, "CLA-1");
  await page.getByLabel("Clavo de acero", { exact: true }).fill("50");
  await move(nail, center.warehouseId, "sale", "97");
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route("**/api/v1/stock?*", async (route) => {
    await held;
    await route.continue();
  });
  await search(page).focus();
  await page.keyboard.type("TUB-1");
  await page.keyboard.press("Enter");
  const send = page.getByRole("button", { name: "Enviar traslado" });
  await expect(send).toBeDisabled();
  answer();
  await expect(page.getByLabel("Tubo PVC", { exact: true })).toHaveValue("1");
  await send.click();
  await expect(page.getByText("Almacén principal quedó en negativo")).toBeVisible();
  await expect(page.getByText("Clavo de acero: -47")).toBeVisible();
  expect((await tenant.read<{ total: number }>("/api/v1/stock-transfers")).total).toBe(1);
});

test("who only reads in a branch is not offered to receive there", async ({ page, tenant }) => {
  const { nail, center, send } = await stocked(tenant);
  const id = await send([{ productId: nail, quantity: "1" }]);
  await tenant.signInAt([center.id], "warehouse", "accountant");
  await page.goto(`/inventory/transfers/${id}`);
  await expect(page.getByRole("button", { name: "Anular" })).toBeVisible();
  await pickBranch(page, "Norte");
  await expect(page.getByRole("button", { name: "Anular" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Recibir" })).toHaveCount(0);
});

test("sending again after losing the answer does not send twice", async ({ page, tenant }) => {
  await stocked(tenant);
  await page.goto("/inventory/transfers/new");
  await scan(page, "CLA-1");
  await page.route("**/api/v1/stock-transfers", async (route) => {
    await route.fetch();
    await route.abort();
  });
  const send = page.getByRole("button", { name: "Enviar traslado" });
  await send.click();
  await expect(page.getByText("No hay conexión con el servidor.")).toBeVisible();
  await expect(page.getByText("Puede que el traslado sí haya salido.")).toBeVisible();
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

test("asks whether a count already saw what arrives or comes back", async ({ page, tenant }) => {
  const { nail, tube, center, north, send, quantityAt } = await stocked(tenant);
  const count = async (warehouseId: string, counted: Record<string, string>) => {
    const data = { warehouseId };
    const { count } = await tenant.write<{ count: { id: string } }>("POST", "/api/v1/stock-counts", data);
    const lines = Object.entries(counted).map(([productId, quantity]) => ({ productId, quantity }));
    await tenant.write("PUT", `/api/v1/stock-counts/${count.id}/lines`, { lines });
    await tenant.write("POST", `/api/v1/stock-counts/${count.id}/apply`);
  };
  const arrives = await send([
    { productId: nail, quantity: "20" },
    { productId: tube, quantity: "5" },
  ]);
  // The nails were already on the shelf. The tubes were still on the truck.
  await count(north.warehouseId, { [nail]: "20", [tube]: "0" });
  await page.goto(`/inventory/transfers/${arrives}`);
  await pickBranch(page, "Norte");
  await page.getByRole("button", { name: "Recibir" }).click();
  await page.getByRole("button", { name: "Confirmar lo que llegó" }).click();
  const dialog = page.getByRole("dialog", { name: "¿Ya había llegado cuando lo contaron?" });
  const confirm = dialog.getByRole("button", { name: "Confirmar lo que llegó" });
  const yes = dialog.getByRole("group", { name: "Clavo de acero" }).getByLabel("Sí, ya estaba");
  await yes.check();
  await yes.press("Enter");
  await expect(dialog.getByRole("group", { name: "Tubo PVC" }).getByLabel("Sí, ya estaba")).toBeFocused();
  // Not without every answer.
  await confirm.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("group", { name: "Tubo PVC" }).getByLabel("No, todavía no").check();
  // Someone counts the tubes again: only that is asked again.
  await count(north.warehouseId, { [tube]: "0" });
  await confirm.click();
  await expect(dialog.getByText("Alguien contó mientras respondías.")).toBeVisible();
  await expect(yes).toBeChecked();
  const stillNot = dialog.getByRole("group", { name: "Tubo PVC" }).getByLabel("No, todavía no");
  await expect(stillNot).not.toBeChecked();
  await stillNot.check();
  await confirm.click();
  await expect(page.getByText("Recibido", { exact: true })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  expect(await quantityAt(nail, north.warehouseId)).toBe("20.0000");
  expect(await quantityAt(tube, north.warehouseId)).toBe("5.0000");

  // It never left: the 80 that were there were counted.
  const stayed = await send([{ productId: nail, quantity: "10" }]);
  await count(center.warehouseId, { [nail]: "80" });
  await page.goto(`/inventory/transfers/${stayed}`);
  await pickBranch(page, "Centro");
  await page.getByRole("button", { name: "Anular" }).click();
  await page.getByLabel("Motivo").fill("No salió");
  await page.getByRole("button", { name: "Anular traslado" }).click();
  const back = page.getByRole("dialog", { name: "¿Ya estaba en el almacén cuando lo contaron?" });
  // Closing it gives back the reason that was typed.
  await back.getByRole("button", { name: "Cancelar" }).click();
  await expect(back).toHaveCount(0);
  await expect(page.getByLabel("Motivo")).toHaveValue("No salió");
  await page.getByRole("button", { name: "Anular traslado" }).click();
  await back.getByLabel("Sí, ya estaba").check();
  await back.getByRole("button", { name: "Anular traslado" }).click();
  await expect(page.getByText("Anulado", { exact: true })).toBeVisible();
  expect(await quantityAt(nail, center.warehouseId)).toBe("80.0000");
});

test("asks about both counts, and what only the second saw stays in the stock", async ({ page, tenant }) => {
  const { nail, north, send, quantityAt } = await stocked(tenant);
  const count = async (quantity: string) => {
    const data = { warehouseId: north.warehouseId };
    const { count } = await tenant.write<{ count: { id: string } }>("POST", "/api/v1/stock-counts", data);
    const lines = [{ productId: nail, quantity }];
    await tenant.write("PUT", `/api/v1/stock-counts/${count.id}/lines`, { lines });
    return count.id;
  };
  const id = await send([{ productId: nail, quantity: "10" }]);
  await tenant.write("POST", `/api/v1/stock-counts/${await count("0")}/apply`);
  const second = await count("10");
  await page.goto(`/inventory/transfers/${id}`);
  await pickBranch(page, "Norte");
  await page.getByRole("button", { name: "Recibir" }).click();
  await page.getByRole("button", { name: "Confirmar lo que llegó" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("group", { name: /Conteo N.º 1,/ })
    .getByLabel("No, todavía no")
    .check();
  await dialog
    .getByRole("group", { name: /Conteo N.º 2,/ })
    .getByLabel("Sí, ya estaba")
    .check();
  await dialog.getByRole("button", { name: "Confirmar lo que llegó" }).click();
  await expect(page.getByText("Recibido", { exact: true })).toBeVisible();
  await tenant.write("POST", `/api/v1/stock-counts/${second}/cancel`, { reason: "Otro día" });
  expect(await quantityAt(nail, north.warehouseId)).toBe("10.0000");
});
