import type { Page } from "@playwright/test";
import { encodeDevSession } from "../src/lib/dev-session";
import { COMPANY, comeBack, expect, type Tenant, test } from "./helpers";

const SECTIONS = ["Ventas", "Cobranzas", "Compras", "Inventario", "Guías", "Clientes", "Proveedores", "Configuración"];
/** Sections that open on one of their screens. */
const TITLES: Partial<Record<string, string>> = { Inventario: "Productos" };

test("goes through the whole menu with the company always in sight", async ({ page, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.goto("/");
  await expect(page).toHaveURL(/\/sales$/);
  const menu = page.getByRole("navigation", { name: "Menú principal" });
  for (const section of SECTIONS) {
    const link = menu.getByRole("link", { name: section, exact: true });
    await link.click();
    await expect(page.getByRole("heading", { level: 1, name: TITLES[section] ?? section })).toBeVisible();
    await expect(link).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("banner")).toContainText(`${COMPANY.legalName}RUC ${COMPANY.ruc}`);
  }
  // With a single branch there is nothing to choose.
  await expect(page.getByLabel("Sucursal")).toHaveCount(0);
});

test("says when the company is not registered", async ({ page, tenant }) => {
  await tenant.signIn("sales");
  await page.goto("/sales");
  await expect(page.getByRole("banner")).toContainText("Todavía no registras los datos de tu empresa.");
});

test("a bad session goes to sign in, but not in circles", async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: "erp-dev-session", value: "broken", url: baseURL }]);
  await page.goto("/sales");
  await expect(page).toHaveURL(/^http:\/\/localhost:3000\/login\?next=/);
  // Back from a sign-in that worked, and still without a session.
  await page.goto("/?signed-in=1");
  await expect(page.getByRole("heading", { name: "No pudimos abrir tu sesión" })).toBeVisible();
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

test("says it when there is no internet, also on Reintentar", async ({ page, context, tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.route("**/api/v1/**", (route) => route.abort());
  await page.goto("/sales");
  const alert = page.getByRole("alert").filter({ hasText: "No hay conexión con el servidor." });
  await expect(alert).toBeVisible();
  await context.setOffline(true);
  const failed = page.waitForEvent("requestfailed");
  await alert.getByRole("button", { name: "Reintentar" }).click();
  await failed;
  await expect(alert).toBeVisible();
  await page.unroute("**/api/v1/**");
  // It loads on its own when the connection comes back.
  await context.setOffline(false);
  await expect(page.getByRole("banner")).toContainText(COMPANY.legalName);
});

test("says that the session ended, and keeps the screen", async ({ page, context, tenant, baseURL }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.clock.install();
  await page.goto("/purchases");
  await expect(page.getByRole("banner")).toContainText(COMPANY.legalName);
  await context.addCookies([{ name: "erp-dev-session", value: "broken", url: baseURL }]);
  await comeBack(page);
  await expect(page.getByRole("alert").filter({ hasText: "Tu sesión terminó." })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Compras" })).toBeVisible();
});

test("never shows the company of another session", async ({ page, tenant, context, baseURL }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.clock.install();
  await page.goto("/sales");
  await expect(page.getByRole("banner")).toContainText(COMPANY.legalName);
  const other = encodeDevSession({
    tenantId: `${tenant.id}-b`,
    user: { id: "b", name: "Luis" },
    roles: ["owner"],
    branches: "all",
  });
  await context.addCookies([{ name: "erp-dev-session", value: other, url: baseURL }]);
  await page.route("**/api/v1/company", (route) => route.fulfill({ status: 400, json: { error: "Falla." } }));
  await comeBack(page);
  await expect(page.getByRole("alert").filter({ hasText: "Falla." })).toBeVisible();
  await expect(page.getByText(COMPANY.legalName)).toHaveCount(0);
  // Back in the first one, a moment later.
  await page.unroute("**/api/v1/company");
  await tenant.signIn("owner");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  await expect(page.getByRole("banner")).toContainText(COMPANY.legalName);
});

test("keeps the current section in sight", async ({ page, tenant }) => {
  await tenant.signIn("sales");
  await page.goto("/settings");
  const menu = page.getByRole("navigation", { name: "Menú principal" });
  await expect(menu.getByRole("link", { name: "Configuración" })).toBeInViewport({ ratio: 0.9 });
});

// The endpoint arrives with task B1, so its answer is simulated here.
test.describe("branches", () => {
  async function serve(page: Page, names: string[]) {
    await page.unroute("**/api/v1/branches");
    const branches = names.map((name) => ({ id: `id-${name}`, name }));
    await page.route("**/api/v1/branches", (route) => route.fulfill({ json: { branches } }));
  }

  test.beforeEach(async ({ page, tenant }) => {
    await tenant.signIn("sales");
    await page.clock.install();
  });

  test("each tab keeps its own", async ({ page, context }) => {
    await serve(page, ["Centro", "Norte"]);
    await page.goto("/sales");
    const picker = page.getByLabel("Sucursal");
    await expect(picker).toHaveValue("id-Centro");
    await picker.selectOption("Norte");
    // A new tab starts in the last one used, and changing it there changes nothing here.
    const other = await context.newPage();
    await serve(other, ["Centro", "Norte"]);
    await other.goto("/sales");
    await expect(other.getByLabel("Sucursal")).toHaveValue("id-Norte");
    await other.getByLabel("Sucursal").selectOption("Centro");
    // A link opened from here in a new tab starts here, although the other tab was used last.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const opened = await context.newPage();
    await serve(opened, ["Centro", "Norte"]);
    await opened.goto("/purchases");
    await expect(opened.getByLabel("Sucursal")).toHaveValue("id-Norte");
    await page.getByRole("link", { name: "Compras" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Compras" })).toBeVisible();
    await page.getByRole("link", { name: "TicketYa ERP, inicio" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Ventas" })).toBeVisible();
    await expect(picker).toHaveValue("id-Norte");
    await page.reload();
    await expect(picker).toHaveValue("id-Norte");
  });

  test("only the user changes it", async ({ page }) => {
    const banner = page.getByRole("banner");
    const picker = page.getByLabel("Sucursal");
    await serve(page, ["Norte"]);
    await page.goto("/sales");
    await expect(banner).toContainText("Sucursal: Norte");
    // Another one is opened, listed first: the user stays where they were.
    await serve(page, ["Centro", "Norte"]);
    await comeBack(page);
    await expect(picker).toHaveValue("id-Norte");
    await page.reload();
    await expect(picker).toHaveValue("id-Norte");
    // Theirs is closed: they choose, instead of being moved to the first one.
    await serve(page, ["Centro"]);
    await comeBack(page);
    await expect(banner).toContainText("Norte ya no está disponible.");
    await page.reload();
    await expect(banner).toContainText("Norte ya no está disponible.");
    await expect(picker).toHaveValue("");
    await picker.selectOption("Centro");
    await expect(banner).toContainText("Sucursal: Centro");
    // The last one is closed too: nothing to choose from.
    await serve(page, []);
    await comeBack(page);
    await expect(banner).toContainText("Centro ya no está disponible.");
    await expect(picker).toHaveCount(0);
  });

  test("another user of the same business does not inherit it", async ({ page, tenant }) => {
    await serve(page, ["Centro", "Norte"]);
    await page.goto("/sales");
    const picker = page.getByLabel("Sucursal");
    await picker.selectOption("Norte");
    await tenant.signIn("warehouse");
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
    await expect(picker).toHaveValue("id-Centro");
    await tenant.signIn("sales");
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
    await expect(picker).toHaveValue("id-Norte");
  });

  test("a failure is shown, never taken as having no branches", async ({ page }) => {
    await page.route("**/api/v1/branches", (route) => route.fulfill({ status: 400, json: { error: "Falla." } }));
    await page.goto("/sales");
    await expect(page.getByRole("alert").filter({ hasText: "Falla." })).toBeVisible();
  });
});

test.describe("branches of the user", () => {
  async function threeBranches(tenant: Tenant) {
    await tenant.write("POST", "/api/v1/company", COMPANY);
    for (const [name, establishmentCode] of [
      ["Norte", "0001"],
      ["Sur", "0002"],
    ]) {
      await tenant.write("POST", "/api/v1/branches", { name, establishmentCode });
    }
    const { branches } = (await tenant.read("/api/v1/branches")) as { branches: { id: string; name: string }[] };
    return branches.map(({ id }) => id) as [string, string, string];
  }
  const options = (page: Page) => page.getByLabel("Sucursal").locator("option").allTextContents();

  test("the header only offers theirs", async ({ page, tenant }) => {
    const [main, north, south] = await threeBranches(tenant);
    await page.clock.install();
    await tenant.signInAt([north, south], "sales");
    await page.goto("/sales");
    const picker = page.getByLabel("Sucursal");
    await expect(picker).toHaveValue(north);
    expect(await options(page)).toEqual(["Norte", "Sur"]);
    // One is taken away while they work there: they notice, and choose.
    await tenant.signInAt([main, south], "sales");
    await comeBack(page);
    await expect(page.getByRole("banner")).toContainText("Norte ya no está disponible.");
    await expect(picker).toHaveValue("");
    // With one there is nothing to choose, and with none they are told what to do.
    await picker.selectOption("Sur");
    await tenant.signInAt([south], "sales");
    await comeBack(page);
    await expect(page.getByRole("banner")).toContainText("Sucursal: Sur");
    await tenant.signInAt([], "sales");
    await comeBack(page);
    await expect(page.getByRole("banner")).toContainText(
      "No tienes una sucursal asignada. Pídesela al dueño del negocio.",
    );
    await expect(picker).toHaveCount(0);
  });

  test("owners and accountants see all of them together, only to read", async ({ page, tenant }) => {
    const [main] = await threeBranches(tenant);
    await page.goto("/sales");
    const picker = page.getByLabel("Sucursal");
    const banner = page.getByRole("banner");
    // An owner starts in a branch: what they create needs one.
    await expect(picker).toHaveValue(main);
    await expect(banner).not.toContainText("Solo consulta");
    await picker.selectOption("Todas las sucursales");
    await expect(banner).toContainText("Solo consulta");
    await page.reload();
    await expect(picker).toHaveValue("all");
    await picker.selectOption("Sur");
    await expect(banner).not.toContainText("Solo consulta");

    await tenant.signInAt([], "accountant");
    await page.reload();
    await expect(picker).toHaveValue(main);
    expect(await options(page)).toEqual(["Todas las sucursales", "Sucursal principal", "Norte", "Sur"]);
    // A seller of every branch works in one at a time.
    await tenant.signIn("sales");
    await page.reload();
    await expect(picker).toHaveValue(main);
    expect(await options(page)).toEqual(["Sucursal principal", "Norte", "Sur"]);
  });
});
