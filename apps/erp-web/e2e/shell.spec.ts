import { COMPANY, expect, test } from "./helpers";

const SECTIONS = ["Ventas", "Compras", "Inventario", "Guías", "Clientes", "Proveedores", "Configuración"];

test("goes through the whole menu with the company always in sight", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/");
  await expect(page).toHaveURL(/\/sales$/);
  const menu = page.getByRole("navigation", { name: "Menú principal" });
  for (const section of SECTIONS) {
    const link = menu.getByRole("link", { name: section, exact: true });
    await link.click();
    await expect(page.getByRole("heading", { level: 1, name: section })).toBeVisible();
    await expect(link).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("banner")).toContainText(`${COMPANY.legalName}RUC ${COMPANY.ruc}`);
  }
  // Without branches there is nothing to choose.
  await expect(page.getByLabel("Sucursal")).toHaveCount(0);
});

test("says when the company is not registered", async ({ page, tenant }) => {
  await tenant.signIn("sales");
  await page.goto("/sales");
  await expect(page.getByRole("banner")).toContainText("Todavía no registras los datos de tu empresa.");
});

test("a bad session is refused, not replaced by the demo one", async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: "erp-dev-session", value: "broken", url: baseURL }]);
  await page.goto("/sales");
  await expect(page.getByRole("alert").filter({ hasText: "Inicia sesión para continuar." })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Menú principal" })).toHaveCount(0);
});

test("recovers with Reintentar after a failure", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.route("**/api/v1/company", (route) => route.abort());
  await page.goto("/sales");
  const alert = page.getByRole("alert").filter({ hasText: "No hay conexión con el servidor." });
  await expect(alert).toBeVisible();
  await page.unroute("**/api/v1/company");
  await alert.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByRole("banner")).toContainText(COMPANY.legalName);
});

// The endpoint arrives with task B1, so its answer is simulated here.
test.describe("branches", () => {
  const serve = (page: import("@playwright/test").Page, names: string[]) =>
    page.route("**/api/v1/branches", (route) =>
      route.fulfill({ json: { branches: names.map((name) => ({ id: `id-${name}`, name })) } }),
    );

  test("chooses one and remembers it", async ({ page, tenant }) => {
    await tenant.signIn("sales");
    await serve(page, ["Centro", "Norte"]);
    await page.goto("/sales");
    const picker = page.getByLabel("Sucursal");
    await expect(picker).toHaveValue("id-Centro");
    await picker.selectOption("Norte");
    await page.getByRole("link", { name: "Compras" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Compras" })).toBeVisible();
    await expect(picker).toHaveValue("id-Norte");
    await page.reload();
    await expect(picker).toHaveValue("id-Norte");
    // Another business on the same computer does not inherit it.
    const other = await page.evaluate(() => Object.keys(localStorage));
    expect(other).toEqual([`erp.branch.${tenant.id}`]);
  });

  test("shows the only one without a selector", async ({ page, tenant }) => {
    await tenant.signIn("sales");
    await serve(page, ["Centro"]);
    await page.goto("/sales");
    await expect(page.getByRole("banner")).toContainText("Sucursal: Centro");
    await expect(page.getByRole("combobox")).toHaveCount(0);
  });

  test("a failure is shown, never taken as having no branches", async ({ page, tenant }) => {
    await tenant.signIn("sales");
    await page.route("**/api/v1/branches", (route) => route.fulfill({ status: 500, json: { error: "Falla." } }));
    await page.goto("/sales");
    await expect(page.getByRole("alert").filter({ hasText: "Falla." })).toBeVisible();
  });
});
