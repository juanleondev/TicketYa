import type { Page } from "@playwright/test";
import { COMPANY, expect, type Tenant, test } from "./helpers";

const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const question = (page: Page) => page.getByRole("dialog", { name: "¿Sales sin guardar?" });

async function openCompany(page: Page, tenant: Tenant) {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/settings");
  await page.getByRole("link", { name: "Empresa" }).click();
  await expect(field(page, "Razón social")).toHaveValue(COMPANY.legalName);
}

test("Enter goes field by field to the button, and only there it saves", async ({ page, tenant }) => {
  const writes: string[] = [];
  page.on("request", (request) => request.method() === "POST" && writes.push(request.url()));
  await tenant.signIn("owner");
  await page.goto("/settings/company");
  await field(page, "RUC").fill(COMPANY.ruc);
  await field(page, "RUC").press("Enter");
  await expect(field(page, "Razón social")).toBeFocused();
  await page.keyboard.type(COMPANY.legalName);
  await page.keyboard.press("Enter");
  await expect(field(page, "Dirección fiscal")).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  const save = page.getByRole("button", { name: "Registrar empresa" });
  await expect(save).toBeFocused();
  expect(writes).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(page.getByText("Datos guardados.")).toBeVisible();
  expect(writes).toHaveLength(1);
});

test("Ctrl+Enter saves from any field", async ({ page, tenant }) => {
  await openCompany(page, tenant);
  await field(page, "Razón social").fill("Otra S.A.C.");
  await field(page, "Razón social").press("Control+Enter");
  await expect(page.getByText("Datos guardados.")).toBeVisible();
  await page.reload();
  await expect(field(page, "Razón social")).toHaveValue("Otra S.A.C.");
});

test("asks before a link loses what was typed", async ({ page, tenant }) => {
  await openCompany(page, tenant);
  const sales = page.getByRole("link", { name: "Ventas" });
  await field(page, "Razón social").fill("Sin guardar");
  await sales.click();
  await question(page).getByRole("button", { name: "Seguir editando" }).click();
  await expect(question(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/settings\/company$/);
  await expect(field(page, "Razón social")).toHaveValue("Sin guardar");

  await sales.click();
  await question(page).getByRole("button", { name: "Salir sin guardar" }).click();
  await expect(page).toHaveURL(/\/sales$/);
});

test("asks before going back", async ({ page, tenant }) => {
  await openCompany(page, tenant);
  await field(page, "Razón social").fill("Sin guardar");
  await page.evaluate(() => history.back());
  await question(page).getByRole("button", { name: "Seguir editando" }).click();
  await expect(field(page, "Razón social")).toHaveValue("Sin guardar");

  await page.evaluate(() => history.back());
  await question(page).getByRole("button", { name: "Salir sin guardar" }).click();
  await expect(page).toHaveURL(/\/settings$/);
});

test("asks before reloading, and never once it is saved", async ({ page, tenant }) => {
  await openCompany(page, tenant);
  await field(page, "Razón social").fill("Otra S.A.C.");
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    return dialog.accept();
  });
  await page.reload();
  expect(asked).toEqual(["beforeunload"]);

  await field(page, "Razón social").fill("Otra S.A.C.");
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Datos guardados.")).toBeVisible();
  await page.getByRole("link", { name: "Ventas" }).click();
  await expect(page).toHaveURL(/\/sales$/);
  await expect(question(page)).toHaveCount(0);
  expect(asked).toHaveLength(1);
});

test("a dialog asks before closing only with something typed", async ({ page, tenant }) => {
  await openCompany(page, tenant);
  const open = page.getByRole("button", { name: "Programar cambio" });
  const form = page.getByRole("dialog", { name: "Programar un cambio de IGV" });
  await open.click();
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);

  await open.click();
  await field(page, "Tasa (%)").fill("10.5");
  await page.keyboard.press("Escape");
  await expect(question(page)).toBeVisible();
  // Escape again is for the question, not for the form.
  await page.keyboard.press("Escape");
  await expect(question(page)).toHaveCount(0);
  await expect(field(page, "Tasa (%)")).toHaveValue("10.5");

  await form.getByRole("button", { name: "Cancelar" }).click();
  await question(page).getByRole("button", { name: "Salir sin guardar" }).click();
  await expect(form).toHaveCount(0);
});

test("an amount shows its thousands, and is never rounded or guessed", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/customers");
  await page.getByRole("button", { name: "Nuevo cliente" }).click();
  const limit = field(page, "Límite de crédito (S/)");
  for (const [typed, shown] of [
    ["12500.5", "12,500.50"],
    ["S/ 1,500", "1,500.00"],
    ["12.345", "12.345"],
    ["3,45", "3,45"],
  ] as const) {
    await limit.fill(typed);
    await limit.blur();
    await expect(limit).toHaveValue(shown);
  }
  await page.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText("Escribe el monto así: 5000.50")).toBeVisible();
});
