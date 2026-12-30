import type { Page } from "@playwright/test";
import { toLimaDateString } from "@ticketya/shared";
import { COMPANY, comeBack, expect, leaveUnsaved, test } from "./helpers";

/** 1×1, transparent. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

test("the owner registers the company and then edits it", async ({ page, tenant }) => {
  await page.goto("/settings");
  await page.getByRole("link", { name: "Empresa" }).click();
  const form = section(page, "Datos de la empresa");
  await expect(section(page, "IGV")).toHaveCount(0);
  await form.getByLabel("RUC").fill("123");
  await form.getByLabel("Razón social").fill(COMPANY.legalName);
  await form.getByRole("button", { name: "Registrar empresa" }).click();
  // The browser stops it before it is sent.
  await expect(form.getByLabel("RUC")).toBeFocused();
  await form.getByLabel("RUC").fill(COMPANY.ruc);
  await form.getByLabel("Dirección fiscal").fill("Av. Grau 123");
  await form.getByLabel("Ubigeo").fill("150101");
  await form.getByRole("button", { name: "Registrar empresa" }).click();

  await expect(page.getByRole("banner")).toContainText(`${COMPANY.legalName}RUC ${COMPANY.ruc}`);
  await expect(page.getByRole("banner")).toContainText("Sucursal: Sucursal principal");
  await expect(section(page, "IGV")).toContainText("18%desde el 01/03/2011Vigente");

  await form.getByLabel("Razón social").fill("Ferretería Nueva S.A.C.");
  await form.getByLabel("Dirección fiscal").fill("");
  await form.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(form.getByRole("status")).toHaveText("Datos guardados.");
  await expect(page.getByRole("banner")).toContainText("Ferretería Nueva S.A.C.");
  expect(await tenant.read("/api/v1/company")).toMatchObject({
    company: { legalName: "Ferretería Nueva S.A.C.", address: null, ubigeo: "150101" },
  });
});

test("saving does not undo what someone else changed meanwhile", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/settings/company");
  const form = section(page, "Datos de la empresa");
  await form.getByLabel("Ubigeo").fill("150102");
  await tenant.write("PATCH", "/api/v1/company", { legalName: "Otro Nombre S.A.C.", address: "Jr. Lima 1" });
  await form.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(form.getByRole("status")).toHaveText("Datos guardados.");
  // The fields now show what the other person saved, so a second save does not undo it either.
  await expect(form.getByLabel("Razón social")).toHaveValue("Otro Nombre S.A.C.");
  await expect(form.getByLabel("Dirección fiscal")).toHaveValue("Jr. Lima 1");
  await form.getByLabel("Ubigeo").fill("150103");
  await form.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(form.getByRole("status")).toHaveText("Datos guardados.");
  await expect
    .poll(() => tenant.read("/api/v1/company"))
    .toMatchObject({ company: { legalName: "Otro Nombre S.A.C.", address: "Jr. Lima 1", ubigeo: "150103" } });
});

test("a change that arrives while the form is open does not mix with it", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.clock.install();
  await page.goto("/settings/company");
  const form = section(page, "Datos de la empresa");
  await expect(form.getByLabel("Dirección fiscal")).toHaveValue("");
  await tenant.write("PATCH", "/api/v1/company", { legalName: "Otro Nombre S.A.C.", address: "Jr. Lima 1" });
  await comeBack(page);
  await expect(page.getByRole("banner")).toContainText("Otro Nombre S.A.C.");
  await expect(form.getByLabel("Dirección fiscal")).toHaveValue("");
});

test("saving without changes shows what the server has", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/settings/company");
  const form = section(page, "Datos de la empresa");
  await expect(form.getByLabel("Dirección fiscal")).toHaveValue("");
  await tenant.write("PATCH", "/api/v1/company", { address: "Jr. Lima 1" });
  await form.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(form.getByRole("status")).toHaveText("Datos guardados.");
  await expect(form.getByLabel("Dirección fiscal")).toHaveValue("Jr. Lima 1");
});

test("says that someone else registered the company first", async ({ page, tenant }) => {
  await page.goto("/settings/company");
  const form = section(page, "Datos de la empresa");
  await form.getByLabel("RUC").fill(" 20999999992 ");
  await form.getByLabel("Razón social").fill("Otra S.A.C.");
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await form.getByRole("button", { name: "Registrar empresa" }).click();
  await expect(form.getByRole("alert")).toContainText("Otra persona ya registró la empresa.");
  await expect(form.getByLabel("Razón social")).toHaveValue("Otra S.A.C.");
  await form.getByRole("button", { name: "Ver los datos registrados" }).click();
  await expect(form.getByLabel("Razón social")).toHaveValue(COMPANY.legalName);
  await expect(form.getByRole("button", { name: "Guardar cambios" })).toBeEnabled();
});

test("nothing can be typed while it saves, so nothing is lost", async ({ page, tenant }) => {
  await page.goto("/settings/company");
  const form = section(page, "Datos de la empresa");
  await page.route("**/api/v1/company", async (route) => {
    if (route.request().method() === "POST") await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await form.getByLabel("RUC").fill(COMPANY.ruc);
  await form.getByLabel("Razón social").fill(COMPANY.legalName);
  await form.getByRole("button", { name: "Registrar empresa" }).click();
  await expect(form.getByLabel("Dirección fiscal")).toHaveAttribute("readonly");
  await expect(form.getByRole("button", { name: "Guardar cambios" })).toBeEnabled();
  await expect(form.getByLabel("Dirección fiscal")).toBeEditable();
  expect(await tenant.read("/api/v1/company")).toMatchObject({ company: { legalName: COMPANY.legalName } });
});

test("says why it could not save, and keeps what was typed", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/settings/company");
  const form = section(page, "Datos de la empresa");
  await form.getByLabel("Razón social").fill("Otra S.A.C.");
  await page.route("**/api/v1/company", (route) => route.abort());
  await form.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(form.getByRole("alert")).toHaveText("No hay conexión con el servidor. Revisa tu internet.");
  await page.unroute("**/api/v1/company");
  await expect(form.getByLabel("Razón social")).toHaveValue("Otra S.A.C.");
  await form.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(form.getByRole("status")).toHaveText("Datos guardados.");
});

test("uploads and removes the logo", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/settings/company");
  const logo = section(page, "Logo");
  const file = logo.getByLabel("Archivo del logo");
  await expect(logo).toContainText("Sin logo");
  await file.setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.from("not a picture") });
  await expect(logo.getByRole("alert")).toHaveText("El archivo no es una imagen PNG o JPG válida.");
  await file.setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.alloc(256 * 1024 + 1) });
  await expect(logo.getByRole("alert")).toHaveText("La imagen pesa más de 256 KB. Elige una más liviana.");

  await file.setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: PNG });
  const image = logo.getByRole("img", { name: "Logo de tu empresa" });
  await expect(image).toHaveAttribute("src", `data:image/png;base64,${PNG.toString("base64")}`);
  await expect(logo.getByRole("alert")).toHaveCount(0);
  await page.reload();
  await expect(image).toBeVisible();

  await logo.getByRole("button", { name: "Quitar" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Quitar logo" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(logo).toContainText("Sin logo");
});

test("programs a change of IGV and removes it", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/settings/company");
  const igv = section(page, "IGV");
  const dialog = page.getByRole("dialog");
  const day = toLimaDateString(Date.now() + 30 * 86_400_000);
  const shown = day.split("-").reverse().join("/");
  const add = async () => {
    await igv.getByRole("button", { name: "Programar cambio" }).click();
    await dialog.getByLabel("Tasa (%)").fill("10,5");
    await dialog.getByLabel("Rige desde").fill(shown);
    await dialog.getByRole("button", { name: "Guardar tasa" }).click();
  };
  await igv.getByRole("button", { name: "Programar cambio" }).click();
  await dialog.getByLabel("Tasa (%)").fill("10,5");
  await dialog.getByLabel("Rige desde").fill("31/2/2027");
  await dialog.getByRole("button", { name: "Guardar tasa" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Escribe la fecha como dd/mm/aaaa, desde hoy en adelante.");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await leaveUnsaved(page);
  await add();
  await expect(dialog).toHaveCount(0);
  await expect(igv.getByRole("listitem")).toHaveText([/^10\.5%desde el /, "18%desde el 01/03/2011Vigente"]);
  await add();
  await expect(dialog.getByRole("alert")).toHaveText("Ya hay una tasa de IGV desde esa fecha. Quítala primero.");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await leaveUnsaved(page);

  await igv.getByRole("button", { name: `Quitar la tasa desde el ${shown}` }).click();
  await dialog.getByRole("button", { name: "Quitar tasa" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(igv.getByRole("listitem")).toHaveCount(1);
  await expect(igv.getByRole("button", { name: /^Quitar/ })).toHaveCount(0);
});

test("other roles only read", async ({ page, tenant }) => {
  await tenant.signIn("accountant");
  await page.goto("/settings/company");
  await expect(page.getByText("Pide al dueño que registre los datos de la empresa.")).toBeVisible();
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.reload();
  await expect(section(page, "Datos de la empresa").getByLabel("RUC")).toHaveAttribute("readonly");
  await expect(section(page, "IGV").getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("main").getByRole("button")).toHaveCount(0);
  // What the owner changes later also reaches them.
  await page.clock.install();
  await page.reload();
  await expect(section(page, "Datos de la empresa").getByLabel("Razón social")).toHaveValue(COMPANY.legalName);
  await tenant.write("PATCH", "/api/v1/company", { legalName: "Otro Nombre S.A.C." });
  await comeBack(page);
  await expect(section(page, "Datos de la empresa").getByLabel("Razón social")).toHaveValue("Otro Nombre S.A.C.");
});
