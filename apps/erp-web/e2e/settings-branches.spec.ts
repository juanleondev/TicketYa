import type { Locator, Page } from "@playwright/test";
import { addTicketyaStores, COMPANY, expect, leaveUnsaved, type Tenant, test } from "./helpers";

const PATH = "/settings/branches";
const FIRST = "Sucursal principal";
const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const rows = (branch: Locator, list: "Almacenes" | "Series") =>
  branch.getByRole("list", { name: list }).getByRole("listitem");

async function openWithCompany(page: Page, tenant: Tenant) {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto(PATH);
  await expect(section(page, FIRST)).toBeVisible();
}

/** Presses a button of the screen and then the one of its dialog, which must close. */
async function confirm(page: Page, button: Locator, label: string) {
  await button.click();
  await page.getByRole("dialog").getByRole("button", { name: label }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("asks for the company first", async ({ page, tenant: _ }) => {
  await page.goto("/settings");
  await page.getByRole("link", { name: /^Sucursales/ }).click();
  await expect(page.getByText("Primero registra tu empresa")).toBeVisible();
  await page.getByRole("link", { name: "Ir a Empresa" }).click();
  await expect(page).toHaveURL(/\/settings\/company$/);
});

test("adds a branch with its own series, edits it, and the header offers it", async ({ page, tenant }) => {
  await openWithCompany(page, tenant);
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "Agregar sucursal" }).click();
  await dialog.getByLabel("Nombre").fill("Tienda Sur");
  await dialog.getByLabel("Código de establecimiento").fill("0000");
  await dialog.getByRole("button", { name: "Agregar sucursal" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Otra sucursal ya usa ese código de establecimiento.");
  await dialog.getByLabel("Código de establecimiento").fill("0001");
  await dialog.getByRole("button", { name: "Agregar sucursal" }).click();
  await expect(dialog).toHaveCount(0);

  const branch = section(page, "Tienda Sur");
  await expect(rows(branch, "Almacenes")).toHaveCount(1);
  await expect(rows(branch, "Almacenes")).toContainText("Principal");
  await expect(rows(branch, "Series")).toHaveCount(5);
  await expect(rows(branch, "Series").filter({ hasText: "F002" })).toContainText("FacturaPróximo número: 1");
  // Working in the first one still: only the user moves to another.
  await expect(page.getByRole("banner").getByLabel("Sucursal").locator("option:checked")).toHaveText(FIRST);

  await branch.getByRole("button", { name: "Editar", exact: true }).click();
  await dialog.getByLabel("Nombre").fill("Tienda Surco");
  await dialog.getByLabel("Teléfono").fill("01 555 0100");
  await dialog.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(section(page, "Tienda Surco")).toContainText("Establecimiento 0001 · Tel. 01 555 0100");
  await page.getByRole("banner").getByLabel("Sucursal").selectOption("Tienda Surco");
});

test("links a branch to its TicketYa store, and to no other branch's", async ({ page, tenant }, info) => {
  const [center] = await addTicketyaStores(info.config, tenant, ["Centro", "Mercado"]);
  await openWithCompany(page, tenant);
  await tenant.write("POST", "/api/v1/branches", { name: "Norte", establishmentCode: "0001" });
  await page.reload();
  const dialog = page.getByRole("dialog");
  const store = dialog.getByLabel("Tienda de TicketYa");
  const edit = (name: string) => section(page, name).getByRole("button", { name: "Editar", exact: true }).click();
  const save = async () => {
    await dialog.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(dialog).toHaveCount(0);
  };

  await edit(FIRST);
  await expect(store.locator("option:checked")).toHaveText("Sin enlazar");
  await store.selectOption("Centro");
  await save();
  await expect(section(page, FIRST)).toContainText("Tienda de TicketYa: Centro");

  await edit("Norte");
  await expect(store.locator(`option[value="${center}"]`)).toBeDisabled();
  await expect(store.locator(`option[value="${center}"]`)).toHaveText(`Centro · enlazada a ${FIRST}`);
  await store.selectOption("Mercado");
  await save();
  await expect(section(page, "Norte")).toContainText("Tienda de TicketYa: Mercado");

  // Unlinked, it is free for another.
  await edit(FIRST);
  await expect(store).toHaveValue(center ?? "");
  await store.selectOption("Sin enlazar");
  await save();
  await expect(section(page, FIRST)).not.toContainText("Tienda de TicketYa");
});

test("a branch can be edited while TicketYa does not answer, and keeps its store", async ({ page, tenant }, info) => {
  const [center] = await addTicketyaStores(info.config, tenant, ["Centro"]);
  await openWithCompany(page, tenant);
  const { branches } = (await tenant.read("/api/v1/branches")) as { branches: { id: string }[] };
  const path = `/api/v1/branches/${branches[0]?.id}`;
  await tenant.write("PATCH", path, { storeId: center });
  const error = "No pudimos leer tus tiendas de TicketYa. Inténtalo de nuevo en unos minutos.";
  await page.route("**/api/v1/stores", (route) => route.fulfill({ status: 503, json: { error } }));
  await page.reload();

  const dialog = page.getByRole("dialog");
  await section(page, FIRST).getByRole("button", { name: "Editar", exact: true }).click();
  await expect(dialog).toContainText("No pudimos leer tus tiendas de TicketYa.");
  await expect(dialog.getByLabel("Tienda de TicketYa")).toBeDisabled();
  await dialog.getByLabel("Teléfono").fill("01 555 0100");
  await dialog.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(section(page, FIRST)).toContainText("Tel. 01 555 0100");
  expect(await tenant.read(path)).toMatchObject({ branch: { phone: "01 555 0100", storeId: center } });
});

test("stores that arrive with the dialog open do not unlink the branch", async ({ page, tenant }, info) => {
  const [center] = await addTicketyaStores(info.config, tenant, ["Centro"]);
  await openWithCompany(page, tenant);
  const { branches } = (await tenant.read("/api/v1/branches")) as { branches: { id: string }[] };
  const path = `/api/v1/branches/${branches[0]?.id}`;
  await tenant.write("PATCH", path, { storeId: center });
  let answer = () => {};
  const opened = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route("**/api/v1/stores", async (route) => {
    await opened;
    await route.continue();
  });
  await page.reload();

  const dialog = page.getByRole("dialog");
  const store = dialog.getByLabel("Tienda de TicketYa");
  await section(page, FIRST).getByRole("button", { name: "Editar", exact: true }).click();
  await expect(store).toBeDisabled();
  answer();
  await expect(store.locator("option:checked")).toHaveText("Centro");
  await dialog.getByLabel("Teléfono").fill("01 555 0100");
  await dialog.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(section(page, FIRST)).toContainText("Tel. 01 555 0100");
  expect(await tenant.read(path)).toMatchObject({ branch: { phone: "01 555 0100", storeId: center } });
});

test("closes a branch and opens it again, but never the last one", async ({ page, tenant }) => {
  await openWithCompany(page, tenant);
  const dialog = page.getByRole("dialog");
  await section(page, FIRST).getByRole("button", { name: "Desactivar", exact: true }).click();
  await dialog.getByRole("button", { name: "Desactivar sucursal" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "Es tu única sucursal activa. Agrega o reactiva otra antes de desactivarla.",
  );
  await dialog.getByRole("button", { name: "Cancelar" }).click();

  await tenant.write("POST", "/api/v1/branches", { name: "Norte", establishmentCode: "0001" });
  await page.reload();
  const branch = section(page, "Norte");
  await confirm(page, branch.getByRole("button", { name: "Desactivar", exact: true }), "Desactivar sucursal");
  await expect(branch).toContainText("Desactivada · Establecimiento 0001");
  // Nothing else to do in it, and nobody can work there.
  await expect(branch.getByRole("button")).toHaveText(["Reactivar"]);
  await expect(page.getByRole("banner").getByLabel("Sucursal")).toHaveCount(0);
  await confirm(page, branch.getByRole("button", { name: "Reactivar" }), "Reactivar sucursal");
  await expect(page.getByRole("banner").getByLabel("Sucursal")).toHaveCount(1);
});

test("adds a warehouse, makes it the default and closes the old one", async ({ page, tenant }) => {
  await openWithCompany(page, tenant);
  const list = rows(section(page, FIRST), "Almacenes");
  const old = "Almacén principal";
  await page.getByRole("button", { name: "Agregar almacén" }).click();
  await page.getByRole("dialog").getByLabel("Nombre").fill("Depósito");
  await page.getByRole("dialog").getByRole("button", { name: "Agregar almacén" }).click();
  await expect(list).toHaveCount(2);
  // The default one cannot be closed.
  await expect(page.getByRole("button", { name: `Desactivar ${old}` })).toHaveCount(0);
  await confirm(page, page.getByRole("button", { name: "Hacer principal Depósito" }), "Hacer principal");
  await expect(list.filter({ hasText: "Depósito" })).toContainText("Principal");
  await confirm(page, page.getByRole("button", { name: `Desactivar ${old}` }), "Desactivar almacén");
  await expect(list.filter({ hasText: old })).toContainText("Desactivado");
  await confirm(page, page.getByRole("button", { name: `Reactivar ${old}` }), "Reactivar almacén");
  await page.getByRole("button", { name: `Editar ${old}` }).click();
  await page.getByRole("dialog").getByLabel("Nombre").fill("Tienda");
  await page.getByRole("dialog").getByRole("button", { name: "Guardar cambios" }).click();
  await expect(list.filter({ hasText: "Tienda" })).toHaveCount(1);
});

test("changes the series of a branch", async ({ page, tenant }) => {
  await openWithCompany(page, tenant);
  const list = rows(section(page, FIRST), "Series");
  const dialog = page.getByRole("dialog");
  await expect(list).toHaveCount(5);
  await page.getByRole("button", { name: "Agregar serie" }).click();
  await expect(dialog).toContainText("No repitas una serie que ya usaste en otro sistema");
  await dialog.getByLabel("Serie", { exact: true }).fill("b010");
  await dialog.getByRole("button", { name: "Agregar serie" }).click();
  // A factura starts with F: the browser stops it.
  await expect(dialog.getByLabel("Serie", { exact: true })).toBeFocused();
  await dialog.getByLabel("Serie", { exact: true }).fill("f010");
  await dialog.getByLabel("Próximo número").fill("250");
  await dialog.getByRole("button", { name: "Agregar serie" }).click();
  await expect(dialog.getByRole("alert")).toContainText("ya tiene una serie activa de");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await leaveUnsaved(page);

  await confirm(page, page.getByRole("button", { name: "Desactivar F001" }), "Desactivar serie");
  await expect(list.filter({ hasText: "F001" })).toContainText("Desactivada");
  await page.getByRole("button", { name: "Agregar serie" }).click();
  await dialog.getByLabel("Serie", { exact: true }).fill("f010");
  await dialog.getByLabel("Próximo número").fill("250");
  await dialog.getByRole("button", { name: "Agregar serie" }).click();
  await expect(list.filter({ hasText: "F010" })).toContainText("Próximo número: 250");

  await page.getByRole("button", { name: "Cambiar número F010" }).click();
  await dialog.getByLabel("Próximo número").fill("300");
  await dialog.getByRole("button", { name: "Guardar número" }).click();
  await expect(list.filter({ hasText: "F010" })).toContainText("Próximo número: 300");
  await confirm(page, page.getByRole("button", { name: "Eliminar F010" }), "Eliminar serie");
  await expect(list.filter({ hasText: "F010" })).toHaveCount(0);
  // Added again, it starts in 1 as the form says, not where it was.
  await page.getByRole("button", { name: "Agregar serie" }).dblclick();
  await dialog.getByLabel("Serie", { exact: true }).fill("F010");
  await dialog.getByRole("button", { name: "Agregar serie" }).click();
  await expect(list.filter({ hasText: "F010" })).toContainText("Próximo número: 1");
  await confirm(page, page.getByRole("button", { name: "Eliminar F010" }), "Eliminar serie");
  await confirm(page, page.getByRole("button", { name: "Reactivar F001" }), "Reactivar serie");
  await expect(list.filter({ hasText: "F001" })).not.toContainText("Desactivada");
});

test("a series with documents only goes up and cannot be deleted", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  // No screen issues documents yet.
  await page.route("**/api/v1/document-series?*", async (route) => {
    const response = await route.fetch();
    const { series } = await response.json();
    for (const row of series) if (row.series === "F001") Object.assign(row, { nextNumber: 8, lastNumber: 7 });
    await route.fulfill({ response, json: { series } });
  });
  await page.goto(PATH);
  await expect(page.getByRole("button", { name: "Eliminar B001" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Eliminar F001" })).toHaveCount(0);
  await page.getByRole("button", { name: "Cambiar número F001" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("su número solo puede subir y no podrás regresarlo");
  await dialog.getByLabel("Próximo número").fill("5");
  await dialog.getByRole("button", { name: "Guardar número" }).click();
  await expect(dialog.getByRole("alert")).toContainText("escribe 8 o uno mayor");
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("shows a failure and recovers", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.route("**/api/v1/warehouses?*", (route) => route.abort());
  await page.goto(PATH);
  const failure = page.getByRole("alert").filter({ hasText: "No se pudo cargar la información" });
  await expect(failure).toBeVisible();
  await page.unroute("**/api/v1/warehouses?*");
  await failure.getByRole("button", { name: "Reintentar" }).click();
  await expect(section(page, FIRST)).toBeVisible();
});

test("says when the list could not be read again after a save", async ({ page, tenant }) => {
  await openWithCompany(page, tenant);
  await page.getByRole("button", { name: "Agregar almacén" }).click();
  await page.route("**/api/v1/warehouses?*", (route) => route.abort());
  await page.getByRole("dialog").getByLabel("Nombre").fill("Depósito");
  await page.getByRole("dialog").getByRole("button", { name: "Agregar almacén" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const failure = page.getByRole("alert").filter({ hasText: "No se pudo cargar la información" });
  await expect(failure).toBeVisible();
  await page.unroute("**/api/v1/warehouses?*");
  await failure.getByRole("button", { name: "Reintentar" }).click();
  await expect(rows(section(page, FIRST), "Almacenes")).toHaveCount(2);
  await expect(failure).toHaveCount(0);
});

test("an untouched number does not undo what someone else set, and nothing is typed while it saves", async ({
  page,
  tenant,
}) => {
  await openWithCompany(page, tenant);
  const { series } = (await tenant.read("/api/v1/document-series")) as { series: { id: string; series: string }[] };
  const id = series.find((row) => row.series === "F001")?.id;
  const dialog = page.getByRole("dialog");
  const row = rows(section(page, FIRST), "Series").filter({ hasText: "F001" });
  await page.getByRole("button", { name: "Cambiar número F001" }).click();
  await tenant.write("PATCH", `/api/v1/document-series/${id}`, { nextNumber: 500 });
  await dialog.getByRole("button", { name: "Guardar número" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toContainText("Próximo número: 500");

  await page.route("**/api/v1/document-series/*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.getByRole("button", { name: "Cambiar número F001" }).click();
  await dialog.getByLabel("Próximo número").fill("600");
  await dialog.getByRole("button", { name: "Guardar número" }).click();
  await expect(dialog.getByLabel("Próximo número")).toHaveAttribute("readonly");
  await expect(row).toContainText("Próximo número: 600");
});

test("a double tap does not confirm by itself", async ({ page, tenant }) => {
  await openWithCompany(page, tenant);
  await page.setViewportSize({ width: 820, height: 1180 });
  const button = page.getByRole("button", { name: "Desactivar F001" });
  await button.click();
  // The dialog opens where the finger is: its button waits before it can be pressed.
  await expect(page.getByRole("button", { name: "Desactivar serie" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Desactivar serie" })).toBeEnabled();
});

test("other roles only read", async ({ page, tenant }) => {
  await tenant.signIn("sales");
  await openWithCompany(page, tenant);
  await expect(rows(section(page, FIRST), "Series")).toHaveCount(5);
  await expect(page.getByRole("main").getByRole("button")).toHaveCount(0);
});
