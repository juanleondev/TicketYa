import type { Page } from "@playwright/test";
import type { ExchangeRate, ListExchangeRatesResponse } from "@ticketya/erp-api/schemas/exchange-rates";
import { toLimaDateString } from "@ticketya/shared";
import { COMPANY, comeBack, expect, type Tenant, test } from "./helpers";

const PATH = "/settings/exchange-rates";
const dayAgo = (days: number) => toLimaDateString(new Date(Date.now() - days * 86_400_000));
const display = (date: string) => date.split("-").reverse().join("/");
const register = (tenant: Tenant, date: string, buy: string, sell: string) =>
  tenant.write("PUT", `/api/v1/exchange-rates/${date}`, { buy, sell });
const saved = async (tenant: Tenant) =>
  ((await tenant.read("/api/v1/exchange-rates")) as ListExchangeRatesResponse).rates;
const today = (page: Page) => page.getByRole("region", { name: "Hoy" });
const row = (page: Page, date: string) => page.getByRole("row").filter({ hasText: display(date) });
const dialogOf = (page: Page) => page.getByRole("dialog");
const openNew = (page: Page) => page.getByRole("button", { name: "Registrar tipo de cambio" }).click();
const save = (page: Page) => dialogOf(page).getByRole("button", { name: "Guardar" }).click();

test.beforeEach(async ({ tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
});

test("says that today has none, and registers it", async ({ page, tenant }) => {
  await page.goto("/settings");
  await page.getByRole("link", { name: "Tipo de cambio" }).click();
  await expect(today(page)).toContainText(`Falta el tipo de cambio del ${display(dayAgo(0))}`);
  await expect(page.getByText("Todavía no hay tipos de cambio")).toBeVisible();
  await openNew(page);
  await expect(dialogOf(page).getByLabel("Fecha")).toHaveValue(display(dayAgo(0)));
  await dialogOf(page).getByLabel("Compra").fill("3,446");
  await dialogOf(page).getByLabel("Venta").fill("3.453");
  await save(page);
  await expect(dialogOf(page)).toHaveCount(0);
  await expect(today(page)).toContainText("3.453");
  await expect(today(page).getByRole("status")).toHaveCount(0);
  await expect(row(page, dayAgo(0))).toContainText("A mano, por ti");
  expect(await saved(tenant)).toMatchObject([{ date: dayAgo(0), buy: "3.446", sell: "3.453", source: "manual" }]);
});

test("a day without a rate uses the last one, and says so", async ({ page, tenant }) => {
  await register(tenant, dayAgo(2), "3.401", "3.409");
  await page.goto(PATH);
  await expect(today(page)).toContainText("3.409");
  await expect(today(page).getByRole("status")).toContainText(`Se usa el último, del ${display(dayAgo(2))}.`);
});

test("explains each mistake, and sends nothing", async ({ page, tenant }) => {
  await page.goto(PATH);
  await openNew(page);
  const dialog = dialogOf(page);
  const buy = dialog.getByLabel("Compra");
  const sell = dialog.getByLabel("Venta");
  await buy.fill("3.453");
  await sell.fill("3.446");
  await save(page);
  await expect(dialog.getByRole("alert")).toHaveText("La venta no puede ser menor que la compra.");
  await sell.fill("34.53");
  await save(page);
  await expect(dialog.getByRole("alert")).toContainText("así: 3.752");
  await sell.fill("3.46");
  for (const date of [display(dayAgo(-1)), "31/02/2026"]) {
    await dialog.getByLabel("Fecha").fill(date);
    await save(page);
    await expect(dialog.getByRole("alert")).toHaveText("Escribe la fecha como dd/mm/aaaa, hasta hoy.");
    // The next one must be a new message, not this one.
    await dialog.getByLabel("Fecha").fill(display(dayAgo(0)));
    await buy.fill("9");
    await save(page);
    await expect(dialog.getByRole("alert")).toHaveText("La venta no puede ser menor que la compra.");
    await buy.fill("3.453");
  }
  expect(await saved(tenant)).toEqual([]);
});

test("warns before replacing the rate of a day that already has one", async ({ page, tenant }) => {
  await register(tenant, dayAgo(3), "3.401", "3.409");
  await page.goto(PATH);
  await openNew(page);
  const dialog = dialogOf(page);
  await expect(dialog.getByRole("status")).toHaveCount(0);
  await dialog.getByLabel("Fecha").fill(display(dayAgo(3)));
  await expect(dialog.getByRole("status")).toContainText(
    "ya tiene compra 3.401, venta 3.409. Si guardas, lo reemplazas.",
  );
  // The day after only borrows it.
  const answered = page.waitForResponse(`**/exchange-rates/${dayAgo(2)}`);
  await dialog.getByLabel("Fecha").fill(display(dayAgo(2)));
  await answered;
  await page.waitForTimeout(300);
  await expect(dialog.getByRole("status")).toHaveCount(0);
});

test("never replaces a rate that was not shown", async ({ page, tenant }) => {
  await page.goto(PATH);
  await openNew(page);
  const dialog = dialogOf(page);
  await dialog.getByLabel("Compra").fill("3.446");
  await dialog.getByLabel("Venta").fill("3.453");
  // SUNAT, or someone else, with the form open.
  await register(tenant, dayAgo(0), "3.401", "3.409");
  await save(page);
  await expect(dialog.getByRole("alert")).toContainText("ya tiene otro tipo de cambio: compra 3.401, venta 3.409");
  await expect(dialog.getByRole("status")).toContainText("Si guardas, lo reemplazas.");
  expect(await saved(tenant)).toMatchObject([{ buy: "3.401" }]);
  // Behind the dialog, the screen already shows it.
  await expect(page.locator("table")).toContainText("3.401");
  await save(page);
  await expect(row(page, dayAgo(0))).toContainText("3.453");
});

test("correcting a row that is out of date does not undo the newer rate", async ({ page, tenant }) => {
  await register(tenant, dayAgo(0), "3.401", "3.409");
  await page.goto(PATH);
  const edit = row(page, dayAgo(0)).getByRole("button", { name: "Corregir" });
  await expect(edit).toBeVisible();
  await register(tenant, dayAgo(0), "3.450", "3.457");
  const dialog = dialogOf(page);
  // Without touching anything.
  await edit.click();
  await save(page);
  await expect(dialog).toHaveCount(0);
  expect(await saved(tenant)).toMatchObject([{ buy: "3.450", sell: "3.457" }]);
  await expect(row(page, dayAgo(0))).toContainText("3.457");
  // With a change.
  await register(tenant, dayAgo(0), "3.460", "3.467");
  await edit.click();
  await dialog.getByLabel("Venta").fill("3.459");
  await save(page);
  await expect(dialog.getByRole("alert")).toContainText("compra 3.460, venta 3.467");
  await expect(dialog.getByRole("status")).toContainText(
    "ya tiene compra 3.460, venta 3.467. Si guardas, lo reemplazas.",
  );
  expect(await saved(tenant)).toMatchObject([{ buy: "3.460", sell: "3.467" }]);
  await save(page);
  await expect(dialog).toHaveCount(0);
  expect(await saved(tenant)).toMatchObject([{ buy: "3.450", sell: "3.459" }]);
});

test("a mistake does not hide that the day already has a rate", async ({ page, tenant }) => {
  await register(tenant, dayAgo(3), "3.401", "3.409");
  await page.goto(PATH);
  await openNew(page);
  const dialog = dialogOf(page);
  await dialog.getByLabel("Compra").fill("3.446");
  await dialog.getByLabel("Venta").fill("3.453");
  await dialog.getByLabel("Fecha").fill(display(dayAgo(-1)));
  await save(page);
  await expect(dialog.getByRole("alert")).toContainText("hasta hoy");
  await dialog.getByLabel("Fecha").fill(display(dayAgo(3)));
  await expect(dialog.getByRole("status")).toContainText("ya tiene compra 3.401, venta 3.409.");
});

test("a day that was deleted no longer counts as registered", async ({ page, tenant }) => {
  await register(tenant, dayAgo(0), "3.401", "3.409");
  await page.goto(PATH);
  await openNew(page);
  await expect(dialogOf(page).getByRole("status")).toContainText("ya tiene");
  await dialogOf(page).getByRole("button", { name: "Cancelar" }).click();
  await row(page, dayAgo(0)).getByRole("button", { name: "Eliminar" }).click();
  await dialogOf(page).getByRole("button", { name: "Eliminar" }).click();
  await expect(today(page)).toContainText("Falta el tipo de cambio");
  await openNew(page);
  await expect(dialogOf(page).getByLabel("Compra")).toBeVisible();
  await expect(dialogOf(page).getByRole("status")).toHaveCount(0);
});

test("a screen left open overnight asks for the new day", async ({ page, tenant }) => {
  await register(tenant, dayAgo(1), "3.401", "3.409");
  // The browser is still in yesterday.
  await page.clock.install({ time: Date.now() - 86_400_000 });
  await page.goto(PATH);
  await expect(today(page)).toContainText(display(dayAgo(1)));
  await expect(today(page).getByRole("status")).toHaveCount(0);
  await page.clock.setSystemTime(Date.now());
  await comeBack(page);
  await expect(today(page)).toContainText(display(dayAgo(0)));
  await expect(today(page).getByRole("status")).toContainText("Se usa el último");
});

test("a screen in view at midnight moves to the new day by itself", async ({ page, tenant }) => {
  await register(tenant, dayAgo(1), "3.401", "3.409");
  await page.clock.install({ time: Date.parse(`${dayAgo(1)}T23:58:00-05:00`) });
  await page.goto(PATH);
  await expect(today(page)).toContainText(display(dayAgo(1)));
  await page.clock.fastForward(180_000);
  await expect(today(page)).toContainText(display(dayAgo(0)));
});

test("corrects a day, and the history keeps both", async ({ page, tenant }) => {
  await register(tenant, dayAgo(1), "3.401", "3.409");
  await page.goto(PATH);
  await row(page, dayAgo(1)).getByRole("button", { name: "Corregir" }).click();
  const dialog = dialogOf(page);
  await expect(dialog.getByLabel("Compra")).toHaveValue("3.401");
  await dialog.getByLabel("Venta").fill("3.419");
  await save(page);
  await expect(row(page, dayAgo(1))).toContainText("3.419");
  await page.goto("/settings/audit-log");
  await expect(page.getByRole("row").filter({ hasText: "Cambió · Tipo de cambio" })).toContainText("3.409 → 3.419");
});

test("typing the numbers it already has does not change them, and a repeated save leaves one trace", async ({
  page,
  tenant,
}) => {
  await register(tenant, dayAgo(0), "3.401", "3.409");
  await page.goto(PATH);
  await openNew(page);
  await dialogOf(page).getByLabel("Compra").fill("3,401");
  await dialogOf(page).getByLabel("Venta").fill("3.409");
  // Saved, but the answer is lost.
  await page.route(`**/api/v1/exchange-rates/${dayAgo(0)}`, async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    await route.fetch();
    await route.abort();
  });
  await save(page);
  await expect(dialogOf(page).getByRole("alert")).toContainText("No hay conexión");
  await page.unroute(`**/api/v1/exchange-rates/${dayAgo(0)}`);
  await save(page);
  await expect(dialogOf(page)).toHaveCount(0);
  await page.goto("/settings/audit-log");
  const changes = page.getByRole("row").filter({ hasText: "Cambió · Tipo de cambio" });
  await expect(changes).toHaveCount(1);
  await expect(changes).toContainText("Sin cambios");
});

test("saving without changes keeps the rate as SUNAT's", async ({ page, tenant }) => {
  await register(tenant, dayAgo(0), "3.401", "3.409");
  // Only its source is changed: the tests cannot reach SUNAT.
  await page.route("**/api/v1/exchange-rates?*", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as ListExchangeRatesResponse;
    const rates = body.rates.map((rate): ExchangeRate => ({ ...rate, source: "sunat", enteredBy: null }));
    await route.fulfill({ response, json: { ...body, rates } });
  });
  let sent = 0;
  page.on("request", (request) => {
    if (request.method() === "PUT") sent++;
  });
  await page.goto(PATH);
  await expect(row(page, dayAgo(0))).toContainText("SUNAT");
  await row(page, dayAgo(0)).getByRole("button", { name: "Corregir" }).click();
  await save(page);
  await expect(dialogOf(page)).toHaveCount(0);
  expect(sent).toBe(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("deletes a day, also when the first answer is lost", async ({ page, tenant }) => {
  await register(tenant, dayAgo(0), "3.401", "3.409");
  await page.goto(PATH);
  await row(page, dayAgo(0)).getByRole("button", { name: "Eliminar" }).click();
  let lost = false;
  await page.route(`**/api/v1/exchange-rates/${dayAgo(0)}`, async (route) => {
    if (route.request().method() !== "DELETE" || lost) return route.continue();
    lost = true;
    await route.fetch();
    await route.abort();
  });
  const confirm = dialogOf(page).getByRole("button", { name: "Eliminar" });
  await confirm.click();
  await expect(dialogOf(page).getByRole("alert")).toContainText("No hay conexión");
  await confirm.click();
  await expect(dialogOf(page)).toHaveCount(0);
  await expect(page.getByText("Todavía no hay tipos de cambio")).toBeVisible();
  await expect(today(page)).toContainText("Falta el tipo de cambio");
});

test("keeps what was typed when it cannot be saved", async ({ page }) => {
  await page.goto(PATH);
  await openNew(page);
  await dialogOf(page).getByLabel("Compra").fill("3.446");
  await dialogOf(page).getByLabel("Venta").fill("3.453");
  await page.route("**/api/v1/exchange-rates/*", (route) =>
    route.request().method() === "PUT" ? route.abort() : route.continue(),
  );
  await save(page);
  await expect(dialogOf(page).getByRole("alert")).toContainText("No hay conexión");
  await expect(dialogOf(page).getByLabel("Venta")).toHaveValue("3.453");
});

test("the accountant edits; sellers and the warehouse only look", async ({ page, tenant }) => {
  await register(tenant, dayAgo(0), "3.401", "3.409");
  await tenant.signIn("accountant");
  await page.goto(PATH);
  await row(page, dayAgo(0)).getByRole("button", { name: "Corregir" }).click();
  await dialogOf(page).getByLabel("Venta").fill("3.41");
  await save(page);
  await expect(row(page, dayAgo(0))).toContainText("3.410");
  await tenant.signIn("sales");
  await page.reload();
  await expect(row(page, dayAgo(0))).toContainText("3.410");
  await expect(page.getByRole("button", { name: /Registrar|Corregir|Eliminar/ })).toHaveCount(0);
});

test("filters by day, and never shows those of another business", async ({ page, tenant }) => {
  for (const days of [0, 1, 2]) await register(tenant, dayAgo(days), "3.401", `3.4${days}9`);
  await page.goto(PATH);
  await expect(page.getByText("1 a 3 de 3")).toBeVisible();
  await page.getByLabel("Hasta").fill(display(dayAgo(1)));
  await page.keyboard.press("Enter");
  await expect(page.getByText("1 a 2 de 2")).toBeVisible();
  await expect(row(page, dayAgo(0))).toHaveCount(0);
  await tenant.signInElsewhere();
  await page.goto(PATH);
  await expect(page.getByText("Todavía no hay tipos de cambio")).toBeVisible();
});
