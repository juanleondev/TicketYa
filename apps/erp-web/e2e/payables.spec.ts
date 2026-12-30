import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { COMPANY, expect, test } from "./helpers";
import { dayAgo, display, openBuyer } from "./purchase-data";

const PATH = "/purchases/payables";
const rows = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
const totals = (page: Page) => page.getByRole("region", { name: /^Totales/ });
const pickBranch = (page: Page, label: string) => page.getByLabel("Sucursal", { exact: true }).selectOption({ label });

test("what is owed and to whom, the first due first, with its totals", async ({ page, tenant }) => {
  const { north, factory, nail, buy } = await openBuyer(tenant);
  await tenant.write("PUT", `/api/v1/exchange-rates/${dayAgo(0)}`, { buy: "3.7", sell: "3.75" });
  // Each one is 20.00 plus IGV.
  await buy({ paymentTermDays: 30 });
  const late = await buy({ issueDate: dayAgo(12), paymentTermDays: 7, supplierId: factory });
  await buy({ paymentTermDays: 3, currency: "USD" });
  await tenant.write("PATCH", `/api/v1/branches/${north.id}`, { name: "Sucursal Los Olivos" });
  const lines = [{ productId: nail, quantity: "5000", unitCost: "2" }];
  await buy({ paymentTermDays: 60, warehouseId: north.warehouseId, lines });

  await page.goto("/sales");
  await page.getByRole("link", { name: "Compras" }).click();
  await page.getByRole("link", { name: "Por pagar" }).click();
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).first().getByRole("cell").filter({ visible: true })).toHaveText([
    `${display(dayAgo(5))}Venció hace 5 días`,
    `Factura F001-${late.number}del ${display(dayAgo(12))}`,
    /Fábrica de Clavos E\.I\.R\.L\.20999999035/,
    // On a tablet, only what is owed.
    ...((page.viewportSize()?.width ?? 0) < 1024 ? [] : [/S\/\s*23\.60/]),
    /S\/\s*23\.60/,
  ]);
  await expect(rows(page).nth(1)).toContainText("Vence en 3 días");
  await expect(rows(page).nth(1)).toContainText("US$");
  await expect(totals(page)).toContainText(/Debes en soles\s*S\/\s*47\.20\s*Vencido\s*S\/\s*23\.60/);
  await expect(totals(page)).toContainText(/Debes en dólares\s*US\$\s*23\.60\s*Vencido\s*US\$\s*0\.00/);
  await expect(page.getByText("Todavía no se registran los pagos")).toBeVisible();

  await pickBranch(page, "Todas las sucursales");
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).last()).toContainText("Sucursal Los Olivos");
  // Without scrolling sideways.
  const table = await page.locator('[data-slot="table-container"]').boundingBox();
  const owed = await rows(page).last().getByRole("cell").last().boundingBox();
  expect((owed?.x ?? 0) + (owed?.width ?? 0)).toBeLessThanOrEqual((table?.x ?? 0) + (table?.width ?? 0) + 1);
  await expect(totals(page)).toContainText(/S\/\s*11,847\.20/);
  await rows(page).first().getByRole("link").click();
  await expect(page.getByRole("heading", { level: 1, name: `Factura F001-${late.number}` })).toBeVisible();
  await expect(page.getByRole("link", { name: "Compras", exact: true }).first()).toBeVisible();
});

test("filters by state, supplier, currency and due date, and exports what they leave", async ({ page, tenant }) => {
  const { factory, buy } = await openBuyer(tenant);
  const late = await buy({ issueDate: dayAgo(12), paymentTermDays: 7, supplierId: factory });
  await buy({ paymentTermDays: 30 });
  const returned = await buy({ paymentTermDays: 5 });
  await tenant.write("POST", `/api/v1/purchases/${returned.id}/credit-notes`, {
    series: "FC01",
    number: "1",
    issueDate: dayAgo(0),
    lines: returned.lines.map(({ id, quantity }) => ({ purchaseLineId: id, quantity })),
  });
  await page.goto(PATH);
  await expect(rows(page)).toHaveCount(2);
  const state = page.getByLabel("Estado");
  await state.selectOption("Sin deuda");
  await expect(rows(page)).toContainText([`F001-${returned.number}`]);
  await expect(rows(page).first().getByRole("cell").last()).toHaveText("—");
  await state.selectOption("Todas");
  await expect(rows(page)).toHaveCount(3);
  await state.selectOption("Vencidas");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText([`F001-${late.number}`]);

  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar a Excel" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("por pagar centro.xlsx");
  const sheet = strFromU8(unzipSync(await readFile(await download.path()))["xl/worksheets/sheet1.xml"] as Uint8Array);
  for (const text of ["Fábrica de Clavos", "20999999035", "Soles", "<v>23.60</v>", "Días de atraso", "<v>5</v>"]) {
    expect(sheet).toContain(text);
  }
  expect(sheet).not.toContain("Importadora");

  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await expect(rows(page)).toHaveCount(2);
  await page.getByLabel("Vence hasta").fill(display(dayAgo(0)));
  await page.getByLabel("Vence hasta").press("Enter");
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByLabel("Vence hasta")).toHaveValue("");
  await page.getByLabel("Moneda").selectOption("Dólares");
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await page.getByRole("button", { name: "Quitar filtros" }).click();

  await page.getByLabel("Proveedor").fill("fábrica");
  await page.getByRole("option", { name: /Fábrica de Clavos/ }).click();
  await expect(rows(page)).toHaveCount(1);
  // The totals are then of that supplier, also after reloading.
  await expect(totals(page)).toContainText(/Le debes en soles\s*S\/\s*23\.60/);
  // It does not go along to the other list.
  await page.getByRole("link", { name: "Compras", exact: true }).last().click();
  await expect(rows(page)).toHaveCount(3);
  await expect(page.getByLabel("Proveedor", { exact: true })).toHaveValue("");
  await page.goBack();
  await expect(rows(page)).toHaveCount(1);
  await page.reload();
  await expect(page.getByLabel("Proveedor", { exact: true })).toHaveValue("Fábrica de Clavos E.I.R.L.");
  await expect(totals(page)).toContainText(/Le debes en soles\s*S\/\s*23\.60/);
});

test("who sees them, without debts, without a company, and after a failure", async ({ page, tenant }) => {
  await page.goto(PATH);
  await expect(page.getByText("Primero registra los datos de tu empresa")).toBeVisible();
  await tenant.write("POST", "/api/v1/company", COMPANY);
  await page.reload();
  await expect(page.getByText(/^No debes nada/)).toBeVisible();
  await expect(totals(page)).toHaveCount(0);

  for (const [role, sees] of [
    ["warehouse", true],
    ["accountant", true],
    ["sales", false],
  ] as const) {
    await tenant.signIn(role);
    await page.goto(PATH);
    await expect(page.getByText(sees ? /^No debes nada/ : "No tienes acceso a las compras")).toBeVisible();
  }

  await tenant.signIn("owner");
  await page.route("**/api/v1/payables?*", (route) => route.fulfill({ status: 400, json: { error: "Algo falló." } }));
  await page.goto(PATH);
  await expect(page.getByRole("alert").filter({ hasText: "Algo falló." })).toBeVisible();
  await expect(page.getByText("No se pudieron cargar los totales.")).toBeVisible();
  await page.unroute("**/api/v1/payables?*");
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByText(/^No debes nada/)).toBeVisible();
});
