import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { expect, test } from "./helpers";
import { dayAgo, display, openBuyer } from "./purchase-data";

const history = (page: Page) => page.getByRole("region", { name: "Historial de compras" });
const rows = (page: Page) => history(page).getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
const pickBranch = (page: Page, label: string) => page.getByLabel("Sucursal", { exact: true }).selectOption({ label });
const plain = (text: string | null) => (text ?? "").replace(/\s/g, " ");

test("a product says from whom it was bought, when and at what cost", async ({ page, tenant }) => {
  const shop = await openBuyer(tenant);
  const path = `/inventory/products/${shop.nail}`;
  await page.goto(path);
  await expect(history(page)).toContainText("Todavía no hay compras en Centro");

  await shop.buy({
    number: "123456",
    issueDate: dayAgo(9),
    lines: [{ productId: shop.nail, quantity: "1200", unitCost: "8.474576" }],
  });
  const lines = [{ productId: shop.nail, quantity: "40", unitCost: "0.5" }];
  const dollars = { currency: "USD", exchangeRate: "3.5", series: "E001", number: "77" };
  await shop.buy({ ...dollars, supplierId: shop.factory, issueDate: dayAgo(2), lines });
  await shop.buy({ warehouseId: shop.north.warehouseId, number: "900", issueDate: dayAgo(5) });
  await page.reload();
  await expect(rows(page)).toHaveCount(2);
  const [latest, first] = [rows(page).nth(0), rows(page).nth(1)];
  for (const text of [display(dayAgo(2)), "Fábrica de Clavos E.I.R.L.", "US$ 0.59", "S/ 2.065", "40", "E001-77"]) {
    await expect.poll(async () => plain(await latest.textContent())).toContain(text);
  }
  for (const text of [display(dayAgo(9)), "Importadora Prueba S.A.", "S/ 10.00", "1,200", "F001-123456"]) {
    await expect.poll(async () => plain(await first.textContent())).toContain(text);
  }

  await pickBranch(page, "Todas las sucursales");
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).nth(1)).toContainText("Norte");
  // Whole, on a tablet too: the table does not hide it to the right.
  await rows(page).nth(1).scrollIntoViewIfNeeded();
  await expect(page.getByRole("columnheader", { name: "Cantidad" })).toBeInViewport({ ratio: 1 });

  const download = page.waitForEvent("download");
  await history(page).getByRole("button", { name: "Exportar a Excel" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("compras 000001.xlsx");
  const sheet = strFromU8(unzipSync(await readFile(await file.path()))["xl/worksheets/sheet1.xml"] ?? new Uint8Array());
  for (const text of ["20999999035", "<v>0.5900000</v>", "<v>2.0650000</v>"]) expect(sheet).toContain(text);

  // The last cost is that of the latest one, and the movements have the cost of their own.
  await expect.poll(async () => plain(await page.getByRole("main").textContent())).toContain("S/ 2.065 · US$ 0.59");
  await page.getByRole("link", { name: "Ver stock" }).click();
  await expect(page.getByRole("columnheader", { name: "Costo unitario con IGV (S/)" })).toBeVisible();
  for (const cost of [/S\/\s10\.00$/, /S\/\s2\.065$/, /S\/\s2\.36$/]) {
    await expect(page.getByRole("cell", { name: cost })).toHaveCount(1);
  }
  await page.goto(path);

  await page.getByRole("link", { name: "Factura E001-77" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Factura E001-77" })).toBeVisible();
});

test("the warehouse sees them; sellers do not", async ({ page, tenant }) => {
  const shop = await openBuyer(tenant);
  await shop.buy();
  await tenant.signIn("warehouse");
  await page.goto(`/inventory/products/${shop.nail}`);
  await expect(rows(page)).toHaveCount(1);
  await tenant.signIn("sales");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Clavo de acero 2 pulgadas" })).toBeVisible();
  await expect(history(page)).toHaveCount(0);
});
