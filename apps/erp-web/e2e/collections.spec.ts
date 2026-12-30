import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { daysAgo, openShopWithCredit, shown } from "./debt-data";
import { COMPANY, expect, test } from "./helpers";

const rows = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
const pickBranch = (page: Page, label: string) => page.getByLabel("Sucursal", { exact: true }).selectOption({ label });

async function exported(page: Page) {
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar a Excel" }).click();
  const download = await downloading;
  const files = unzipSync(await readFile(await download.path()));
  const sheetOf = (number: number) => {
    const file = files[`xl/worksheets/sheet${number}.xml`];
    return file && strFromU8(file);
  };
  return { name: download.suggestedFilename(), sheets: [sheetOf(1), sheetOf(2)] };
}

test("who owes, how much is overdue and since when, in each branch", async ({ page, tenant }) => {
  const { north, addCustomer, sell, sellBefore } = await openShopWithCredit(tenant);
  const builder = await addCustomer("Constructora Prueba S.A.");
  const shop = await addCustomer("Bodega Puntual E.I.R.L.");
  // Due 10 and 70 days ago.
  await sellBefore(40, builder.id, "1200.50");
  await sellBefore(100, builder.id, "300");
  await sell(shop.id, "80");
  await sell(shop.id, "45", { branchId: north.id });

  await page.goto("/sales");
  await page.getByRole("link", { name: "Cobranzas" }).click();
  await expect(rows(page)).toHaveCount(2);
  const row = rows(page).first();
  await expect(row).toContainText("Constructora Prueba S.A.");
  await expect(row.getByRole("cell")).toHaveText([
    new RegExp(builder.docNumber),
    shown(daysAgo(70)),
    "—",
    /1,200\.50/,
    "—",
    /300\.00/,
    "—",
    /1,500\.50/,
  ]);
  const totals = page.getByRole("region", { name: "Totales" });
  await expect(totals).toContainText(/Por cobrar en soles\s*S\/\s*1,580\.50\s*Vencido\s*S\/\s*1,500\.50/);

  await page.getByLabel("Deudas", { exact: true }).selectOption({ label: "Solo vencidas" });
  await expect(rows(page)).toHaveCount(1);
  const file = await exported(page);
  expect(file.name).toBe("cobranzas centro.xlsx");
  for (const text of ["Constructora Prueba S.A.", builder.docNumber, "Soles", "1200.50", "1500.50"]) {
    expect(file.sheets[0]).toContain(text);
  }
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await expect(rows(page)).toHaveCount(2);

  await pickBranch(page, "Norte");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("45.00");
  await expect(totals).toContainText(/S\/\s*45\.00/);
  await pickBranch(page, "Todas las sucursales");
  await expect(rows(page).filter({ hasText: "Bodega" })).toContainText("125.00");
});

test("the statement of a customer, by period, on paper and in Excel", async ({ page, tenant }) => {
  const { addCustomer, sell, sellBefore, collect } = await openShopWithCredit(tenant);
  const { id, docNumber } = await addCustomer("Constructora Prueba S.A.");
  const old = await sellBefore(40, id, "500");
  await collect(id, old.id, "150", { receivedDate: daysAgo(20), reference: "BCP 0012" });
  const wrong = await collect(id, old.id, "99");
  await tenant.write("POST", `/api/v1/collections/${wrong.collection.id}/void`, { reason: "No era de este cliente" });
  await tenant.write("PUT", `/api/v1/exchange-rates/${daysAgo(0)}`, { buy: "3.7", sell: "3.75" });
  await sell(id, "60", { currency: "USD" });

  await page.goto("/customers");
  await page.getByRole("link", { name: "Constructora Prueba S.A." }).click();
  await page.getByRole("link", { name: "Ver su estado de cuenta" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Constructora Prueba S.A." })).toBeVisible();
  await expect(page.getByText(`${docNumber} · Del ${shown(daysAgo(89))} al ${shown(daysAgo(0))}`)).toBeVisible();
  const soles = page.getByRole("region", { name: "Soles" });
  await expect(soles.getByRole("row")).toContainText([
    /Movimiento/,
    /Saldo anterior.*0\.00/,
    new RegExp(`${shown(daysAgo(40))}.*Factura F001-1.*Vence el ${shown(daysAgo(10))}.*500\\.00.*500\\.00`),
    new RegExp(`${shown(daysAgo(20))}.*Cobro: Transferencia BCP 0012.*Paga F001-1.*150\\.00.*350\\.00`),
    /Saldo final.*500\.00.*150\.00.*350\.00/,
  ]);
  await expect(soles).toContainText(new RegExp(`Vencido al ${shown(daysAgo(0))}: S/\\s*350\\.00`));
  const dollars = page.getByRole("region", { name: "Dólares" });
  await expect(dollars.getByRole("row").last()).toContainText(/US\$\s*60\.00/);
  await expect(dollars).not.toContainText("Vencido");

  const file = await exported(page);
  expect(file.name).toBe(`estado de cuenta ${docNumber} ${daysAgo(89)} a ${daysAgo(0)}.xlsx`);
  for (const text of ["Factura F001-1", "Cobro: Transferencia BCP 0012", "350.00"]) {
    expect(file.sheets[0]).toContain(text);
  }
  expect(file.sheets[1]).toContain("60.00");

  // On paper: who sends it, without the menu or the buttons.
  await page.emulateMedia({ media: "print" });
  await expect(page.getByText(`RUC ${COMPANY.ruc}`).last()).toBeVisible();
  await expect(page.getByText("Sucursal: Centro")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Menú principal" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Imprimir o guardar PDF" })).toBeHidden();
  await expect(soles).toBeVisible();
  // Not a footer, which would repeat at the end of each page.
  await expect(soles.getByRole("rowgroup").last()).toHaveCSS("display", "table-row-group");
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => {
    window.print = () => document.body.setAttribute("data-printed", "yes");
  });
  await page.getByRole("button", { name: "Imprimir o guardar PDF" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-printed", "yes");

  await page.getByLabel("Desde", { exact: true }).fill(shown(daysAgo(30)));
  // Without leaving the field first: the file is of the new period.
  expect((await exported(page)).name).toContain(daysAgo(30));
  await expect(soles.getByRole("row").nth(1)).toContainText(/Saldo anterior.*500\.00/);
  await expect(soles).not.toContainText("Factura F001-1");
  await page.getByLabel("Hasta", { exact: true }).fill(shown(daysAgo(50)));
  await page.getByLabel("Hasta", { exact: true }).press("Enter");
  await expect(page.getByText("La fecha inicial debe ser anterior a la final.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Imprimir o guardar PDF" })).toBeDisabled();
});

test("a sale in instalments, and the debts of a closed branch", async ({ page, tenant }) => {
  const { north, accept, addCustomer, sell } = await openShopWithCredit(tenant);
  const { id } = await addCustomer("Constructora Prueba S.A.");
  const instalments = [
    { dueDate: daysAgo(-10), amount: "100" },
    { dueDate: daysAgo(-20), amount: "200" },
  ];
  await accept(await sell(id, "300", { branchId: north.id, payment: { condition: "credit", instalments } }));
  await page.goto("/collections");
  await expect(page.getByText("Nadie debe nada en Centro")).toBeVisible();

  await tenant.write("PATCH", `/api/v1/branches/${north.id}`, { active: false });
  await page.reload();
  await expect(rows(page)).toContainText("300.00");
  await page.getByRole("link", { name: "Constructora Prueba S.A." }).click();
  await expect(page.getByText(`En 2 cuotas, la última vence el ${shown(daysAgo(-20))}`)).toBeVisible();
});

test("nothing to show, a broken link, a failure, and who may not see it", async ({ page, tenant }) => {
  const { addCustomer } = await openShopWithCredit(tenant);
  const { id } = await addCustomer("Constructora Prueba S.A.");
  await page.goto("/collections");
  await expect(page.getByText("Nadie debe nada en Centro")).toBeVisible();
  await expect(page.getByRole("region", { name: "Totales" })).toHaveCount(0);
  await page.goto(`/collections/debts/${id}`);
  await expect(page.getByText("No hay movimientos en este periodo")).toBeVisible();
  await expect(page.getByRole("button", { name: "Exportar a Excel" })).toBeDisabled();
  for (const wrong of ["x", "01900000-0000-7000-8000-00000000ffff"]) {
    await page.goto(`/collections/debts/${wrong}`);
    await expect(page.getByText("No encontramos este cliente")).toBeVisible();
  }

  await page.route("**/api/v1/receivables/**", (route) => route.abort());
  await page.goto(`/collections/debts/${id}`);
  await expect(page.getByRole("alert").filter({ hasText: "No hay conexión con el servidor." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Imprimir o guardar PDF" })).toBeDisabled();
  await page.goto("/collections");
  await expect(page.getByText("No se pudieron cargar los totales.")).toBeVisible();
  await page.goto(`/collections/debts/${id}`);
  await expect(page.getByRole("alert").filter({ hasText: "No hay conexión" })).toBeVisible();
  await page.unroute("**/api/v1/receivables/**");
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByText("No hay movimientos en este periodo")).toBeVisible();

  await tenant.signIn("warehouse");
  for (const path of ["/collections", `/collections/debts/${id}`]) {
    await page.goto(path);
    await expect(page.getByText("No tienes acceso a las cobranzas")).toBeVisible();
  }
  await page.goto(`/customers/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: "Constructora Prueba S.A." })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ver su estado de cuenta" })).toHaveCount(0);
});
