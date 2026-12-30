import type { Page } from "@playwright/test";
import { COMPANY, expect, leaveUnsaved, type Tenant, test } from "./helpers";

type Row = { id: string; name: string };
const dialogOf = (page: Page) => page.getByRole("dialog");
const list = (page: Page, name: string) => page.getByRole("list", { name, exact: true }).getByRole("listitem");
const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const tab = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Inventario" }).getByRole("link", { name });

async function addRow(tenant: Tenant, path: string, data: object) {
  return Object.values(await tenant.write<Record<string, Row>>("POST", `/api/v1/${path}`, data))[0] as Row;
}
async function addProduct(tenant: Tenant, data: object) {
  const { units } = await tenant.read<{ units: Row[] }>("/api/v1/units");
  return addRow(tenant, "products", { name: "Faja A-42", unitId: units[0]?.id, ...data });
}

/** Fills the name in the open dialog and presses its button. */
async function saveName(page: Page, name: string, label: string) {
  await dialogOf(page).getByLabel("Nombre").fill(name);
  await dialogOf(page).getByRole("button", { name: label }).click();
}

test("adds, edits and deletes brands", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/inventory");
  await tab(page, "Marcas").click();
  await expect(page.getByText("Todavía no hay marcas")).toBeVisible();
  for (const name of ["Ñandú", "Andina"]) {
    await page.getByRole("button", { name: "Agregar marca" }).click();
    await saveName(page, name, "Agregar marca");
    await expect(dialogOf(page)).toHaveCount(0);
  }
  await expect(list(page, "Marcas")).toHaveText([/^Andina/, /^Ñandú/]);

  // A repeated name is said in the dialog, which keeps what was typed.
  await page.getByRole("button", { name: "Editar Andina" }).click();
  await saveName(page, "ñandú", "Guardar cambios");
  await expect(dialogOf(page).getByRole("alert")).toHaveText("Ya tienes una marca con ese nombre.");
  await saveName(page, "Andes", "Guardar cambios");
  await expect(list(page, "Marcas")).toHaveText([/^Andes/, /^Ñandú/]);

  await page.getByRole("searchbox", { name: "Buscar una marca" }).fill("nandu");
  await expect(list(page, "Marcas")).toHaveText([/^Ñandú/]);
  await page.getByRole("searchbox").fill("otra");
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await page.getByRole("searchbox").fill("");

  await page.getByRole("button", { name: "Eliminar Ñandú" }).click();
  await dialogOf(page).getByRole("button", { name: "Eliminar marca" }).click();
  await expect(list(page, "Marcas")).toHaveText([/^Andes/]);
});

test("what a product uses is not deleted, and its new name shows in the products", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  const brand = await addRow(tenant, "brands", { name: "Andina" });
  await addProduct(tenant, { brandId: brand.id });
  await page.goto("/inventory/products");
  await expect(page.getByRole("row", { name: /Faja A-42/ })).toContainText("Andina");
  await tab(page, "Marcas").click();
  await page.getByRole("button", { name: "Eliminar Andina" }).click();
  await dialogOf(page).getByRole("button", { name: "Eliminar marca" }).click();
  await expect(dialogOf(page).getByRole("alert")).toHaveText("No puedes eliminar la marca porque tiene productos.");
  await dialogOf(page).getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: "Editar Andina" }).click();
  await saveName(page, "Andes", "Guardar cambios");
  await expect(dialogOf(page)).toHaveCount(0);
  await tab(page, "Productos").click();
  await expect(page.getByRole("row", { name: /Faja A-42/ })).toContainText("Andes");
});

test("families keep their groups", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/inventory/families");
  await expect(page.getByText("Todavía no hay familias")).toBeVisible();
  for (const name of ["Rodamientos", "Fajas"]) {
    await page.getByRole("button", { name: "Agregar familia" }).click();
    await saveName(page, name, "Agregar familia");
    await expect(section(page, name)).toContainText("Todavía no tiene grupos.");
  }
  for (const name of ["De rodillos", "De bolas"]) {
    await page.getByRole("button", { name: "Agregar grupo Rodamientos" }).click();
    await saveName(page, name, "Agregar grupo");
    await expect(dialogOf(page)).toHaveCount(0);
  }
  await expect(list(page, "Grupos de Rodamientos")).toHaveText([/^De bolas/, /^De rodillos/]);
  await expect(section(page, "Fajas")).toContainText("Todavía no tiene grupos.");

  // By a group, only it; by the family, with all of its groups.
  await page.getByRole("searchbox").fill("rodillos");
  await expect(list(page, "Grupos de Rodamientos")).toHaveText([/^De rodillos/]);
  await expect(section(page, "Fajas")).toHaveCount(0);
  await page.getByRole("searchbox").fill("rodamientos bolas");
  await expect(list(page, "Grupos de Rodamientos")).toHaveText([/^De bolas/]);
  await page.getByRole("searchbox").fill("rodamientos");
  await expect(list(page, "Grupos de Rodamientos")).toHaveCount(2);

  await page.getByRole("button", { name: "Eliminar Rodamientos" }).click();
  await dialogOf(page).getByRole("button", { name: "Eliminar familia" }).click();
  await expect(dialogOf(page).getByRole("alert")).toHaveText(
    "No puedes eliminar la familia porque tiene grupos o productos.",
  );
  await dialogOf(page).getByRole("button", { name: "Cancelar" }).click();
  for (const name of ["De rodillos", "De bolas"]) {
    await page.getByRole("button", { name: `Eliminar ${name}` }).click();
    await dialogOf(page).getByRole("button", { name: "Eliminar grupo" }).click();
    await expect(dialogOf(page)).toHaveCount(0);
  }
  await page.getByRole("button", { name: "Eliminar Rodamientos" }).click();
  await dialogOf(page).getByRole("button", { name: "Eliminar familia" }).click();
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await page.getByRole("searchbox").fill("");
  await expect(section(page, "Fajas")).toBeVisible();
});

test("a unit has the code of SUNAT", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/inventory/units");
  await expect(list(page, "Unidades").filter({ hasText: "Unidad" })).toContainText("NIU · Unidad (bienes)");
  await page.getByRole("button", { name: "Agregar unidad" }).click();
  await saveName(page, "Rollo", "Agregar unidad");
  // Nothing is saved without a code.
  await expect(dialogOf(page).getByLabel("Código SUNAT")).toBeFocused();
  await dialogOf(page).getByLabel("Código SUNAT").selectOption("MTR · Metro");
  await dialogOf(page).getByRole("button", { name: "Agregar unidad" }).click();
  await expect(list(page, "Unidades").filter({ hasText: "Rollo" })).toContainText("MTR · Metro");
  await page.getByRole("button", { name: "Editar Rollo" }).click();
  await dialogOf(page).getByLabel("Código SUNAT").selectOption("NIU · Unidad (bienes)");
  await dialogOf(page).getByRole("button", { name: "Guardar cambios" }).click();
  await expect(list(page, "Unidades").filter({ hasText: "Rollo" })).toContainText("NIU");

  const { units } = await tenant.read<{ units: Row[] }>("/api/v1/units");
  await addProduct(tenant, { unitId: units.find(({ name }) => name === "Rollo")?.id });
  await page.getByRole("button", { name: "Editar Rollo" }).click();
  await dialogOf(page).getByLabel("Código SUNAT").selectOption("HUR · Hora");
  await dialogOf(page).getByRole("button", { name: "Guardar cambios" }).click();
  await expect(dialogOf(page).getByRole("alert")).toContainText("La unidad ya tiene productos");
  await dialogOf(page).getByRole("button", { name: "Cancelar" }).click();
  await leaveUnsaved(page);
  await expect(list(page, "Unidades").filter({ hasText: "Rollo" })).toContainText("NIU");
});

/** The next one of those requests reaches the server, but its answer does not come back. */
async function loseAnswer(page: Page, method: string) {
  let lost = false;
  await page.unroute("**/api/v1/brands**");
  await page.route("**/api/v1/brands**", async (route) => {
    if (route.request().method() !== method || lost) return route.fallback();
    lost = true;
    await route.fetch();
    await route.abort();
  });
}

test("repeating what was saved without an answer does it once", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/inventory/brands");
  const failure = dialogOf(page).getByRole("alert");
  const add = page.getByRole("button", { name: "Agregar marca" });
  await loseAnswer(page, "POST");
  await add.press("Enter");
  await saveName(page, "Andin", "Agregar marca");
  await expect(failure).toContainText("No hay conexión con el servidor.");
  // Corrected, it would be a second one.
  await saveName(page, "Andina", "Agregar marca");
  await expect(failure).toContainText("Ya se registró con lo que escribiste antes.");
  await expect(page.locator("ul", { hasText: "Andin" })).toHaveCount(1);
  await saveName(page, "Andin", "Agregar marca");
  await expect(dialogOf(page)).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect(list(page, "Marcas")).toHaveText([/^Andin/]);

  await loseAnswer(page, "PATCH");
  await page.getByRole("button", { name: "Editar Andin" }).click();
  await saveName(page, "Andes", "Guardar cambios");
  await expect(failure).toContainText("No hay conexión con el servidor.");
  // Back to the first name: it has to be sent, because the server has the other one.
  await saveName(page, "Andin", "Guardar cambios");
  await expect(dialogOf(page)).toHaveCount(0);
  expect(await tenant.read("/api/v1/brands")).toMatchObject({ brands: [{ name: "Andin" }] });

  await loseAnswer(page, "DELETE");
  await page.getByRole("button", { name: "Eliminar Andin" }).click();
  await dialogOf(page).getByRole("button", { name: "Eliminar marca" }).click();
  await expect(failure).toContainText("No hay conexión con el servidor.");
  await dialogOf(page).getByRole("button", { name: "Eliminar marca" }).click();
  await expect(page.getByText("Todavía no hay marcas")).toBeVisible();
  await expect(dialogOf(page)).toHaveCount(0);
});

test("a repeated name can be corrected and added", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await addRow(tenant, "brands", { name: "Andina" });
  await page.goto("/inventory/brands");
  await page.getByRole("button", { name: "Agregar marca" }).click();
  await saveName(page, "ANDINA", "Agregar marca");
  await expect(dialogOf(page).getByRole("alert")).toHaveText("Ya tienes una marca con ese nombre.");
  await saveName(page, "Norte", "Agregar marca");
  await expect(list(page, "Marcas")).toHaveText([/^Andina/, /^Norte/]);
  // A search in place does not hide a new one.
  await page.getByRole("searchbox").fill("andina");
  await expect(list(page, "Marcas")).toHaveCount(1);
  await page.getByRole("button", { name: "Agregar marca" }).click();
  await saveName(page, "Sur", "Agregar marca");
  await expect(list(page, "Marcas")).toHaveCount(3);
  await expect(page.getByRole("searchbox")).toHaveValue("");
});

test("others only read, and a failure can be retried", async ({ page, tenant }) => {
  await page.goto("/inventory/units");
  await expect(page.getByText("Primero registra los datos de tu empresa")).toBeVisible();
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await tenant.signIn("sales");
  await page.route("**/api/v1/units", (route) => route.abort());
  await page.goto("/inventory/units");
  await expect(page.getByText("No se pudo cargar la información")).toBeVisible();
  await page.unroute("**/api/v1/units");
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(list(page, "Unidades").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Agregar|Editar|Eliminar/ })).toHaveCount(0);
  await tenant.signIn("warehouse");
  await page.reload();
  await expect(page.getByRole("button", { name: "Agregar unidad" })).toBeVisible();
});
