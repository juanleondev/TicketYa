import type { Page } from "@playwright/test";
import { newOpensslPfx, newPfx } from "../../erp-api/test/einvoicing/certificates";
import { RUC } from "../../erp-api/test/einvoicing/samples";
import { expect, type Tenant, test } from "./helpers";

const PATH = "/settings/sunat";
const API = "**/api/v1/sunat-account";
const PASSWORD = "clave pfx ";
const SOL_PASSWORD = "clave & <sol>";
const COMPANY = { ruc: RUC, legalName: "Ferretería Prueba S.A.C." };
const file = (buffer: Uint8Array) => ({
  name: "certificado.pfx",
  mimeType: "application/x-pkcs12",
  buffer: Buffer.from(buffer),
});
const pfx = newPfx(PASSWORD);

const dialogOf = (page: Page) => page.getByRole("dialog");
const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

async function fillCertificate(page: Page, buffer: Uint8Array = pfx, password = PASSWORD) {
  await dialogOf(page).getByLabel("Archivo").setInputFiles(file(buffer));
  await dialogOf(page).getByLabel("Contraseña del certificado").fill(password);
}
async function fillSol(page: Page, user = "USUARIO1", password = SOL_PASSWORD) {
  await dialogOf(page).getByLabel("Usuario", { exact: true }).fill(user);
  await dialogOf(page).getByLabel("Contraseña SOL").fill(password);
}
const save = (page: Page) => dialogOf(page).getByRole("button", { name: "Guardar" }).click();

/** Saves both through the screen. */
async function register(page: Page, tenant: Tenant, buffer = pfx) {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto(PATH);
  await page.getByRole("button", { name: "Registrar certificado" }).click();
  await fillCertificate(page, buffer);
  await fillSol(page);
  await save(page);
  await expect(dialogOf(page)).toHaveCount(0);
}

test("registers both, and nothing secret comes back or stays", async ({ page, tenant }) => {
  const answers: string[] = [];
  page.on("response", async (response) => {
    if (response.url().includes("/api/")) answers.push(await response.text().catch(() => ""));
  });
  await register(page, tenant);
  await expect(section(page, "Certificado digital")).toContainText("Vale hasta el 31/12/2035");
  await expect(section(page, "Certificado digital")).toContainText("Vigente");
  await expect(section(page, "Usuario SOL")).toContainText("USUARIO1");

  await page.reload();
  await expect(section(page, "Usuario SOL")).toContainText("USUARIO1");
  const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]));
  const seen = [kept, page.url(), await page.content(), ...answers].join("\n");
  for (const secret of [PASSWORD, SOL_PASSWORD, "&lt;sol&gt;", Buffer.from(pfx).toString("base64").slice(0, 40)]) {
    expect(seen).not.toContain(secret);
  }
  // Opened again, its fields are empty.
  await page.getByRole("button", { name: "Cambiar usuario SOL" }).click();
  await expect(dialogOf(page).getByLabel("Contraseña SOL")).toHaveValue("");
});

test("changes each one on its own, and both are in the history without secrets", async ({ page, tenant }) => {
  await register(page, tenant);
  await page.getByRole("button", { name: "Cambiar usuario SOL" }).click();
  await expect(dialogOf(page).getByLabel("Archivo")).toHaveCount(0);
  await fillSol(page, "USUARIO2", "otra clave");
  await save(page);
  await expect(section(page, "Usuario SOL")).toContainText("USUARIO2");
  await expect(section(page, "Certificado digital")).toContainText("31/12/2035");

  await page.getByRole("button", { name: "Cambiar certificado" }).click();
  await expect(dialogOf(page).getByLabel("Contraseña SOL")).toHaveCount(0);
  await fillCertificate(page, newPfx("", { years: [2026, 2030] }), "");
  await save(page);
  await expect(section(page, "Certificado digital")).toContainText("31/12/2029");
  await expect(section(page, "Usuario SOL")).toContainText("USUARIO2");

  // OpenSSL makes them like the real ones: `newPfx` writes an ñ in the password wrongly. It lasts 9 days.
  await page.getByRole("button", { name: "Cambiar certificado" }).click();
  await fillCertificate(page, newOpensslPfx("contraseña"), "contraseña");
  await save(page);
  await expect(section(page, "Certificado digital")).toContainText(/Vence en \d+ días/);

  await page.goto("/settings/audit-log?entity=sunat_account");
  const rows = page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toContainText("Cambió · Conexión con SUNAT");
  await expect(rows.nth(2)).toContainText("Usuario SOL: USUARIO1 → USUARIO2");
});

test("the credentials of guides are on their own, and their secret is not shown again", async ({ page, tenant }) => {
  await register(page, tenant);
  const guides = section(page, "Credenciales de guías");
  await expect(guides).toContainText("Todavía no las registras.");
  await guides.getByRole("button", { name: "Registrar credenciales" }).click();
  await dialogOf(page).getByLabel("ID").fill(" 11111111-2222-3333-4444-555555555555 ");
  await dialogOf(page).getByLabel("Clave", { exact: true }).fill("secreto+/==");
  await save(page);
  await expect(guides).toContainText("11111111-2222-3333-4444-555555555555");

  await page.reload();
  await guides.getByRole("button", { name: "Cambiar credenciales" }).click();
  await expect(dialogOf(page).getByLabel("Clave", { exact: true })).toHaveValue("");
  expect(await page.content()).not.toContain("secreto+/==");
  await dialogOf(page).getByRole("button", { name: "Cancelar" }).click();

  // They are still there without the certificate, to be able to delete them.
  await page.getByRole("button", { name: "Eliminar certificado y usuario SOL" }).click();
  await dialogOf(page).getByRole("button", { name: "Eliminar" }).click();
  await expect(page.getByText("Todavía no registras tu certificado")).toBeVisible();
  await tenant.write("PATCH", "/api/v1/company", { ruc: "20999999991" });
  await page.reload();
  await expect(guides).toContainText("Registra las credenciales del RUC nuevo");
  await guides.getByRole("button", { name: "Eliminar credenciales" }).click();
  await dialogOf(page).getByRole("button", { name: "Eliminar" }).click();
  await expect(guides).toHaveCount(0);

  await page.goto("/settings/audit-log?entity=sunat_guide_account");
  const rows = page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Eliminó · Credenciales de guías");
});

test("says what is wrong and keeps the rest of the form", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto(PATH);
  await page.getByRole("button", { name: "Registrar certificado" }).click();
  await fillSol(page);
  const error = dialogOf(page).getByRole("alert");
  for (const [buffer, password, message] of [
    [pfx, "otra", "La contraseña no abre el certificado."],
    [Buffer.from("hola"), "x", "El archivo no es un certificado válido. Debe ser .pfx o .p12."],
    [Buffer.alloc(70_000), "x", "El archivo pesa más de 64 KB: no parece un certificado. Debe ser .pfx o .p12."],
    [Buffer.alloc(0), "x", "El archivo está vacío. Elige otro."],
    [newPfx("x", { years: [2020, 2022] }), "x", "El certificado ya venció."],
    [newPfx("x", { unit: "AGENTE 20999999991" }), "x", "El certificado es de otro RUC."],
  ] as const) {
    await fillCertificate(page, buffer, password);
    await save(page);
    await expect(error).toHaveText(message);
  }
  await fillCertificate(page);
  await fillSol(page, `${RUC}USUARIO`);
  await save(page);
  await expect(error).toHaveText("Escribe el usuario SOL sin el RUC.");
  await dialogOf(page).getByLabel("Usuario", { exact: true }).fill("USUARIO1");
  await save(page);
  await expect(section(page, "Usuario SOL")).toContainText("USUARIO1");
});

test("warns about a certificate without a RUC", async ({ page, tenant }) => {
  await register(page, tenant, newPfx(PASSWORD, { unit: "SIN NUMERO" }));
  await expect(section(page, "Certificado digital")).toContainText("no dice de qué RUC es");
});

test("with another RUC, asks for both again", async ({ page, tenant }) => {
  await register(page, tenant);
  await tenant.write("PATCH", "/api/v1/company", { ruc: "20999999991" });
  await page.reload();
  await expect(page.getByRole("alert").filter({ hasText: "Cambiaste el RUC" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Cambiar/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Registrar de nuevo" }).click();
  await fillCertificate(page, newPfx("x", { unit: "RUC 20999999991" }), "x");
  await fillSol(page, "NUEVO1");
  await save(page);
  await expect(section(page, "Usuario SOL")).toContainText("NUEVO1");
  await expect(page.getByText("No se puede enviar nada a SUNAT")).toHaveCount(0);
});

// The API cannot be made to save these: a certificate has to expire, or the key of the server to change.
for (const [problem, says, button] of [
  ["expired", "Tu certificado venció el 31/12/2026", "Cambiar certificado"],
  ["unreadable", "No se pueden leer los datos que guardaste", "Registrar de nuevo"],
] as const) {
  test(`says what to do when it is ${problem}`, async ({ page, tenant }) => {
    await tenant.write("POST", "/api/v1/company", COMPANY);
    const certificate = { validFrom: "2025-01-01T05:00:00.000Z", validTo: "2027-01-01T04:59:59.000Z", namesRuc: true };
    await page.route(API, (route) =>
      route.fulfill({ json: { sunatAccount: { solUser: "USUARIO1", certificate, problem } } }),
    );
    await page.goto(PATH);
    await expect(page.getByRole("alert").filter({ hasText: says })).toBeVisible();
    await expect(page.getByRole("button", { name: button })).toBeVisible();
  });
}

test("deletes it after asking", async ({ page, tenant }) => {
  await register(page, tenant);
  await page.getByRole("button", { name: "Eliminar certificado y usuario SOL" }).click();
  await expect(dialogOf(page)).toContainText("No podrás enviar comprobantes a SUNAT");
  await dialogOf(page).getByRole("button", { name: "Eliminar" }).click();
  await expect(page.getByText("Todavía no registras tu certificado")).toBeVisible();
});

test("needs the company first, and only the owner gets in", async ({ page, tenant }) => {
  await page.goto(PATH);
  await page.getByRole("link", { name: "Registrar empresa" }).click();
  await expect(page).toHaveURL(/\/settings\/company$/);

  await tenant.write("POST", "/api/v1/company", COMPANY);
  await tenant.signIn("accountant");
  await page.goto("/settings");
  await expect(page.getByRole("link", { name: "Empresa" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Conexión con SUNAT" })).toHaveCount(0);
  await page.goto(PATH);
  await expect(page.getByText("No tienes permiso para hacer esto.")).toBeVisible();
});

test("a failure to load can be tried again", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.route(API, (route) => route.fulfill({ status: 403, json: { error: "Falla de prueba." } }));
  await page.goto(PATH);
  await expect(page.getByText("Falla de prueba.")).toBeVisible();
  await page.unroute(API);
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByRole("button", { name: "Registrar certificado" })).toBeVisible();
});
