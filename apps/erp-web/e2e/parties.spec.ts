import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { COMPANY, expect, type Tenant, test } from "./helpers";

const rows = (page: Page) => page.getByRole("table").getByRole("rowgroup").nth(1).getByRole("row");
const alert = (page: Page, text: string) => page.getByRole("alert").filter({ hasText: text });

const CUSTOMER = {
  docType: "ruc",
  docNumber: "20999999019",
  name: "Constructora Ñandú S.A.C.",
  tradeName: "Ñandú",
  address: "Av. Ejemplo 123",
  ubigeo: "150122",
  contactName: "Luz Ramos",
  contactPhone: "999 888 777",
  isCustomer: true,
  paymentTermDays: 30,
  creditLimit: "5000.50",
  taxStatus: "ACTIVO",
  taxCondition: "HABIDO",
  taxCheckedAt: "2026-12-01T15:00:00.000Z",
};
const PERSON = { docType: "dni", docNumber: "12345678", name: "Ana Pérez", isCustomer: true };
const SUPPLIER = {
  docType: "ruc",
  docNumber: "20999999027",
  name: "Importadora Prueba S.A.",
  isSupplier: true,
  supplierCurrency: "USD",
  taxStatus: "BAJA DE OFICIO",
  taxCondition: "NO HABIDO",
  taxCheckedAt: "2026-12-01T15:00:00.000Z",
};

async function register(tenant: Tenant, ...parties: object[]) {
  await tenant.write("POST", "/api/v1/company", COMPANY);
  const ids: string[] = [];
  for (const party of parties) {
    const body = await tenant.write<{ party: { id: string } }>("POST", "/api/v1/parties", party);
    ids.push(body.party.id);
  }
  return ids as [string, ...string[]];
}

test("lists customers and suppliers apart, and one that is both in the two", async ({ page, tenant }) => {
  await register(tenant, CUSTOMER, PERSON, SUPPLIER, {
    ...SUPPLIER,
    docNumber: "20999999035",
    name: "Pinturas Prueba E.I.R.L.",
    isCustomer: true,
  });
  await page.goto("/customers");
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).nth(0)).toContainText("Ana Pérez");
  const row = rows(page).filter({ hasText: "Constructora Ñandú S.A.C." });
  for (const text of ["RUC 20999999019", "Luz Ramos", "999 888 777", "30 días, hasta S/ 5,000.50", "ACTIVO, HABIDO"]) {
    await expect(row).toContainText(text);
  }
  await page.getByRole("link", { name: "Proveedores" }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(0)).toContainText("Importadora Prueba S.A.");
  await expect(rows(page).nth(0)).toContainText("Dólares");
  await expect(rows(page).nth(0)).toContainText("BAJA DE OFICIO, NO HABIDO");
  await expect(rows(page).nth(1)).toContainText("Pinturas Prueba E.I.R.L.");
});

test("searches by name or document without writing it in any address", async ({ page, tenant }) => {
  await register(tenant, CUSTOMER, PERSON);
  const urls: string[] = [];
  page.on("request", (request) => urls.push(request.url()));
  await page.goto("/customers");
  await expect(rows(page)).toHaveCount(2);
  const search = page.getByRole("searchbox", { name: "Buscar por nombre o documento" });
  await search.pressSequentially("nandu sac");
  await expect(rows(page)).toHaveCount(1);
  await search.fill("12345678");
  await expect(rows(page)).toContainText("Ana Pérez");
  await search.fill("nadie");
  await expect(page.getByText("No hay resultados")).toBeVisible();
  expect(page.url()).not.toContain("nadie");
  expect(urls.filter((url) => /nandu|12345678|nadie/.test(url))).toEqual([]);
});

test("says when there are none, and never shows those of another business", async ({ page, tenant }) => {
  await page.goto("/customers");
  await expect(page.getByText("Todavía no hay clientes")).toBeVisible();
  await page.goto("/suppliers");
  await expect(page.getByText("Todavía no hay proveedores")).toBeVisible();
  const [id] = await register(tenant, CUSTOMER);
  await page.goto(`/customers/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: CUSTOMER.name })).toBeVisible();
  await tenant.signInElsewhere();
  await page.reload();
  await expect(page.getByText("No encontramos este cliente")).toBeVisible();
  await page.goto("/suppliers/cortado");
  await expect(page.getByText("No encontramos este proveedor")).toBeVisible();
});

test("exports each piece of data in its own column", async ({ page, tenant }) => {
  await register(tenant, CUSTOMER);
  await page.goto("/customers");
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByRole("columnheader", { name: "Límite de crédito" })).toHaveCount(0);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar a Excel" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("clientes.xlsx");
  const sheet = strFromU8(unzipSync(await readFile(await file.path()))["xl/worksheets/sheet1.xml"] ?? new Uint8Array());
  for (const text of [
    "Límite de crédito (S/)",
    "<v>5000.50</v>",
    "<v>30</v>",
    "20999999019",
    "Av. Ejemplo 123 · Miraflores, Lima, Lima",
  ]) {
    expect(sheet).toContain(text);
  }
});

test("opens a customer with all its data, and goes back", async ({ page, tenant }) => {
  const [id] = await register(tenant, CUSTOMER);
  await tenant.write("POST", `/api/v1/parties/${id}/addresses`, {
    label: "Obra Surco",
    address: "Jr. Prueba 456",
    ubigeo: "150140",
    reference: "Portón azul",
  });
  await page.goto("/customers");
  await page.getByRole("link", { name: CUSTOMER.name }).click();
  await expect(page.getByRole("heading", { level: 1, name: CUSTOMER.name })).toBeVisible();
  for (const text of [
    "RUC 20999999019",
    "Av. Ejemplo 123 · Miraflores, Lima, Lima",
    "Consultado el 01/12/2026 10:00",
    "30 días, hasta S/ 5,000.50",
    "Obra Surco",
    "Jr. Prueba 456 · Santiago de Surco, Lima, Lima",
    "Portón azul",
  ]) {
    await expect(page.getByText(text)).toBeVisible();
  }
  await expect(page.getByText("SUNAT lo reporta como")).toHaveCount(0);
  await page.getByRole("main").getByRole("link", { name: "Clientes" }).click();
  await expect(rows(page)).toHaveCount(1);
});

test("warns when SUNAT reports the RUC as closed", async ({ page, tenant }) => {
  const [id] = await register(tenant, SUPPLIER);
  await page.goto(`/suppliers/${id}`);
  await expect(alert(page, "SUNAT lo reporta como BAJA DE OFICIO, NO HABIDO")).toBeVisible();
});

test("deletes after asking, and keeps the data for the history", async ({ page, tenant }) => {
  const [id] = await register(tenant, CUSTOMER, PERSON);
  await page.goto("/customers");
  await page.getByRole("link", { name: CUSTOMER.name }).click();
  await page.getByRole("button", { name: "Eliminar" }).click();
  const dialog = page.getByRole("dialog", { name: `¿Eliminar a ${CUSTOMER.name}?` });
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Eliminar" }).click();
  await dialog.getByRole("button", { name: "Eliminar" }).click();
  await expect(page).toHaveURL(/\/customers$/);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("Ana Pérez");
  await page.goto(`/customers/${id}`);
  await expect(alert(page, "Está eliminado")).toBeVisible();
  await expect(page.getByText("RUC 20999999019")).toBeVisible();
  await expect(page.getByRole("button", { name: "Eliminar" })).toHaveCount(0);
  await page.goto("/settings/audit-log");
  await expect(rows(page).first()).toContainText("Eliminó · Cliente o proveedor");
});

test("a failed deletion is said and changes nothing", async ({ page, tenant }) => {
  const [id] = await register(tenant, CUSTOMER);
  await page.goto(`/customers/${id}`);
  await page.route(`**/api/v1/parties/${id}`, (route) =>
    route.request().method() === "DELETE" ? route.abort() : route.continue(),
  );
  await page.getByRole("button", { name: "Eliminar" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Eliminar" }).click();
  await expect(alert(page, "No hay conexión con el servidor.")).toBeVisible();
  await page.unroute(`**/api/v1/parties/${id}`);
  // Someone else deleted it meanwhile: the API says so.
  await tenant.write("DELETE", `/api/v1/parties/${id}`);
  await dialog.getByRole("button", { name: "Eliminar" }).click();
  await expect(alert(page, "Está eliminado")).toBeVisible();
  await expect(page.getByRole("button", { name: "Eliminar" })).toHaveCount(0);
});

test("repeats a deletion whose answer was lost", async ({ page, tenant }) => {
  const [id] = await register(tenant, CUSTOMER);
  await page.goto(`/customers/${id}`);
  let lost = false;
  await page.route(`**/api/v1/parties/${id}`, async (route) => {
    if (lost || route.request().method() !== "DELETE") return route.continue();
    lost = true;
    await route.fetch();
    await route.abort();
  });
  await page.getByRole("button", { name: "Eliminar" }).click();
  const confirm = page.getByRole("dialog").getByRole("button", { name: "Eliminar" });
  await confirm.click();
  await expect(alert(page, "No hay conexión con el servidor.")).toBeVisible();
  await confirm.click();
  await expect(page).toHaveURL(/\/customers$/);
  await expect(page.getByText("Todavía no hay clientes")).toBeVisible();
});

test("a deletion whose answer was lost is seen after cancelling", async ({ page, tenant }) => {
  const [id] = await register(tenant, CUSTOMER);
  await page.goto(`/customers/${id}`);
  await page.route(`**/api/v1/parties/${id}`, async (route) => {
    if (route.request().method() !== "DELETE") return route.continue();
    await route.fetch();
    await route.abort();
  });
  await page.getByRole("button", { name: "Eliminar" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Eliminar" }).click();
  await expect(alert(page, "No hay conexión con el servidor.")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(alert(page, "Está eliminado")).toBeVisible();
});

test("a long link in an address stays inside the page", async ({ page, tenant }) => {
  const [id] = await register(tenant, CUSTOMER);
  await tenant.write("POST", `/api/v1/parties/${id}/addresses`, {
    address: "Jr. Prueba 456",
    reference: `https://maps.example/${"a".repeat(270)}`,
  });
  await page.goto(`/customers/${id}`);
  const card = page.getByRole("region", { name: "Direcciones de entrega" });
  await expect(card).toContainText("https://maps.example/");
  const box = await card.boundingBox();
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
});

test("only the owner and the accountant can delete", async ({ page, tenant }) => {
  const [id] = await register(tenant, CUSTOMER);
  await tenant.signIn("sales");
  await page.goto(`/customers/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: CUSTOMER.name })).toBeVisible();
  await expect(page.getByRole("button", { name: "Eliminar" })).toHaveCount(0);
  await tenant.signIn("accountant");
  await page.reload();
  await expect(page.getByRole("button", { name: "Eliminar" })).toBeVisible();
});

test("shows a failure and recovers", async ({ page, tenant }) => {
  const [id] = await register(tenant, CUSTOMER);
  await page.route("**/api/v1/parties/**", (route) => route.abort());
  await page.goto("/customers");
  await expect(alert(page, "No se pudo cargar la información")).toBeVisible();
  await page.goto(`/customers/${id}`);
  await expect(alert(page, "No hay conexión con el servidor.")).toBeVisible();
  await page.unroute("**/api/v1/parties/**");
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByRole("heading", { level: 1, name: CUSTOMER.name })).toBeVisible();
});
