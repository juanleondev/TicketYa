import type { Page } from "@playwright/test";
import { COMPANY, expect, test } from "./helpers";

const dialogOf = (page: Page) => page.getByRole("dialog");
const list = (page: Page, name: string) => page.getByRole("list", { name, exact: true }).getByRole("listitem");
const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
/** The button of the dialog, not the one that opened it. */
const confirm = (page: Page, name: string) => dialogOf(page).getByRole("button", { name }).click();

test("saves drivers, vehicles and carriers, changes them and deletes them", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/despatch-guides");
  await page.getByRole("link", { name: "Transporte" }).click();
  await expect(page.getByText("Todavía no hay choferes.")).toBeVisible();

  await press(page, "Agregar chofer");
  // The browser stops what the API would refuse, before sending it.
  await page.getByLabel("Número").fill("1234567");
  await page.getByLabel("Nombres").fill("Luis");
  await page.getByLabel("Apellidos").fill("Prueba Uno");
  await page.getByLabel("Licencia de conducir").fill("q-12345678");
  await confirm(page, "Agregar chofer");
  await expect(page.getByLabel("Número")).toBeFocused();
  await page.getByLabel("Número").fill("12345678");
  await confirm(page, "Agregar chofer");
  await expect(list(page, "Choferes")).toHaveText([/Luis Prueba Uno.*DNI 12345678 · Licencia Q12345678/]);

  // One field alone, and the document, which goes whole.
  await press(page, "Editar Luis Prueba Uno");
  await page.getByLabel("Documento").selectOption({ label: "Carné de extranjería" });
  await confirm(page, "Guardar cambios");
  await expect(list(page, "Choferes")).toHaveText([/Carné de extranjería 12345678/]);

  await press(page, "Agregar vehículo");
  await page.getByLabel("Placa").fill("abc-123");
  await page.getByLabel("Descripción").fill("Camión blanco");
  await confirm(page, "Agregar vehículo");
  await expect(list(page, "Vehículos")).toHaveText([/ABC123.*Camión blanco/]);
  // A repeated one is said in the dialog, which keeps what was typed.
  await press(page, "Agregar vehículo");
  await page.getByLabel("Placa").fill("ABC 123");
  await confirm(page, "Agregar vehículo");
  await expect(dialogOf(page).getByRole("alert")).toHaveText("Ya tienes un vehículo con esa placa.");
  await page.getByLabel("Placa").fill("XYZ987");
  await confirm(page, "Agregar vehículo");
  await expect(list(page, "Vehículos")).toHaveText([/ABC123/, /XYZ987/]);

  await press(page, "Agregar transportista");
  await page.getByLabel("RUC").fill("20999999002");
  await page.getByLabel("Razón social").fill("Transportes Prueba S.A.");
  await confirm(page, "Agregar transportista");
  await expect(dialogOf(page).getByRole("alert")).toHaveText("El RUC del transportista no existe. Revísalo.");
  await page.getByLabel("RUC").fill("20999999001");
  await page.getByLabel("Registro del MTC").fill("15-1234 cnp");
  await confirm(page, "Agregar transportista");
  await expect(list(page, "Transportistas")).toHaveText([/Transportes Prueba S\.A\..*RUC 20999999001 · MTC 151234CNP/]);
  await press(page, "Editar Transportes Prueba S.A.");
  await page.getByLabel("Registro del MTC").fill("");
  await confirm(page, "Guardar cambios");
  await expect(list(page, "Transportistas")).toHaveText([/RUC 20999999001(?! · MTC)/]);

  await press(page, "Eliminar ABC123");
  await confirm(page, "Eliminar vehículo");
  await expect(list(page, "Vehículos")).toHaveText([/XYZ987/]);
});

test("after a lost answer, adding again does not add a second one", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/despatch-guides/transport");
  await press(page, "Agregar vehículo");
  await page.getByLabel("Placa").fill("ABC123");
  await page.route(
    "**/api/v1/vehicles",
    async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await confirm(page, "Agregar vehículo");
  await expect(dialogOf(page).getByRole("alert")).toContainText("No hay conexión con el servidor.");
  await confirm(page, "Agregar vehículo");
  await expect(dialogOf(page)).toHaveCount(0);
  await expect(list(page, "Vehículos")).toHaveText([/ABC123/]);
});

test("says when the list could not be read again after a change", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await tenant.write("POST", "/api/v1/vehicles", { plate: "ABC123" });
  await page.goto("/despatch-guides/transport");
  await press(page, "Eliminar ABC123");
  await page.route("**/api/v1/vehicles", (route) => route.abort());
  await confirm(page, "Eliminar vehículo");
  const section = page.getByRole("region", { name: "Vehículos" });
  await expect(section.getByText("No se pudo cargar la información")).toBeVisible();
  await page.unroute("**/api/v1/vehicles");
  await section.getByRole("button", { name: "Reintentar" }).click();
  await expect(section.getByText("Todavía no hay vehículos.")).toBeVisible();
  await expect(section.getByRole("alert")).toHaveCount(0);
});

test("the accountant does not see them", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await tenant.signIn("accountant");
  await page.goto("/despatch-guides/transport");
  await expect(page.getByText("Tu rol no emite guías")).toBeVisible();
  await expect(page.getByRole("button", { name: "Agregar chofer" })).toHaveCount(0);
  await tenant.signIn("warehouse");
  await page.reload();
  await expect(page.getByRole("button", { name: "Agregar chofer" })).toBeVisible();
});
