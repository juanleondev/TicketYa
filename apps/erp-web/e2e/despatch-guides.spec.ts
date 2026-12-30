import type { Page } from "@playwright/test";
import { toLimaDateString } from "@ticketya/shared";
import { expect, type Tenant, test } from "./helpers";
import { openShop } from "./stock-data";

const row = (page: Page, number: string) => page.getByRole("row").filter({ hasText: number });
const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const DRIVER = { idType: "dni", idNumber: "87654321", firstNames: "Luis", lastNames: "Prueba", licence: "Q87654321" };
type Guide = { guide: { id: string } };

/** Two branches with 50 nails in the first, and how to issue a guide of 5 of them. */
async function setUp(tenant: Tenant) {
  const shop = await openShop(tenant);
  await tenant.write("PATCH", "/api/v1/company", { address: "Av. Principal 100", ubigeo: "150101" });
  await tenant.write("PATCH", `/api/v1/branches/${shop.north.id}`, { address: "Av. Norte 20", ubigeo: "150102" });
  const nail = await shop.add("Clavo de acero", { sku: "CLA-2", listPrice: "10" });
  await shop.move(nail, shop.center.warehouseId, "adjustment", "50");
  const { party } = await tenant.write<{ party: { id: string } }>("POST", "/api/v1/parties", {
    isCustomer: true,
    docType: "ruc",
    docNumber: "20999999027",
    name: "Constructora Peñón S.A.",
  });
  const carriage = {
    transportDate: toLimaDateString(new Date()),
    transport: { kind: "private", plate: "abc-123", driver: DRIVER },
    grossWeight: { value: "1200.5" },
    packages: 3,
  };
  const issue = async (more: object = {}) =>
    (
      await tenant.write<Guide>("POST", "/api/v1/despatch-guides", {
        ...carriage,
        branchId: shop.center.id,
        recipientId: party.id,
        reason: { kind: "sale" },
        destination: { address: "Jr. Obra 5", ubigeo: "150102" },
        lines: [
          { productId: nail, quantity: "5" },
          { description: "Caja de muestras", quantity: "1" },
        ],
        ...more,
      })
    ).guide.id;
  return { shop, nail, party, carriage, issue };
}

test("lists the guides of the branch, and finds them by number or recipient", async ({ page, tenant }) => {
  const { shop, nail, party, issue } = await setUp(tenant);
  const { document } = await tenant.write<{ document: { id: string } }>("POST", "/api/v1/sales-documents", {
    branchId: shop.center.id,
    type: "factura",
    customerId: party.id,
    payment: { condition: "cash", payments: [{ method: "cash" }] },
    lines: [{ productId: nail, quantity: "2", unitPrice: "10" }],
  });
  await issue();
  await issue({ salesDocumentId: document.id, lines: [{ productId: nail, quantity: "2" }] });
  const reason = { kind: "other", description: "Préstamo para una feria", movesStock: false };
  await issue({ branchId: shop.north.id, reason });

  await page.goto("/despatch-guides");
  await expect(row(page, "T001-1")).toContainText("Constructora Peñón S.A.");
  await expect(row(page, "T001-1")).toContainText("Venta");
  await expect(row(page, "T001-1")).toContainText(/Por enviar a SUNAT|Aceptado/);
  await expect(row(page, "T001-2").getByRole("link", { name: "F001-1" })).toBeVisible();
  await expect(row(page, "T002-1")).toHaveCount(0);
  const search = page.getByRole("searchbox");
  await search.fill("T001-2");
  await expect(row(page, "T001-1")).toHaveCount(0);
  await expect(row(page, "T001-2")).toBeVisible();
  await search.fill("penon");
  await expect(row(page, "T001-1")).toBeVisible();
  await search.fill("nadie");
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await page.getByLabel("SUNAT").selectOption("Rechazado");
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await page.getByRole("button", { name: "Quitar filtros" }).click();

  await page.getByLabel("Sucursal").selectOption("Todas las sucursales");
  await expect(row(page, "T002-1")).toContainText("Norte");
  await expect(row(page, "T002-1")).toContainText("Préstamo para una feria");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar a Excel" }).click();
  expect((await download).suggestedFilename()).toBe("guias todas las sucursales.xlsx");
});

test("a guide with what travels, how, and the stock that left with it", async ({ page, tenant }) => {
  const { issue } = await setUp(tenant);
  await issue({ note: "Tocar el timbre" });
  // As before SUNAT answers, however fast the one of the tests does it.
  await page.route(/\/despatch-guides\/[0-9a-f-]{36}$/, async (route) => {
    const response = await route.fetch();
    const { guide } = await response.json();
    await route.fulfill({ response, json: { guide: { ...guide, status: "pending" } } });
  });
  await page.goto("/despatch-guides");
  await page.getByRole("link", { name: "T001-1" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Guía T001-1" })).toBeVisible();
  await expect(page.getByText("Los productos no pueden salir hasta que SUNAT acepte la guía.")).toBeVisible();
  await expect(region(page, "Productos")).toContainText("Caja de muestras");
  await expect(region(page, "Recorrido")).toContainText("Av. Principal 100 · Lima, Lima, Lima");
  await expect(region(page, "Recorrido")).toContainText("Jr. Obra 5 · Ancón, Lima, Lima");
  await expect(region(page, "Transporte")).toContainText("1,200.5 kg");
  await expect(region(page, "Transporte")).toContainText("ABC123");
  await expect(region(page, "Transporte")).toContainText("Luis Prueba");
  await expect(region(page, "Resumen")).toContainText("Tocar el timbre");
  const move = region(page, "Movimientos de stock").getByRole("row").filter({ hasText: "Clavo de acero" });
  await expect(move).toContainText("-5");
  await expect(move).toContainText("45");
  // From the stock back to the guide.
  await move.getByRole("link", { name: "Clavo de acero" }).click();
  await page.getByRole("link", { name: "Guía de remisión T001-1" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Guía T001-1" })).toBeVisible();
});

test("the guide of a transfer, with a carrier", async ({ page, tenant }) => {
  const { shop, nail, carriage } = await setUp(tenant);
  const carrier = { ruc: "20999999001", name: "Transportes Prueba S.A.C.", mtcNumber: "15123CNG" };
  await tenant.write("POST", "/api/v1/stock-transfers", {
    fromWarehouseId: shop.center.warehouseId,
    toWarehouseId: shop.north.warehouseId,
    lines: [{ productId: nail, quantity: "4" }],
    guide: { ...carriage, transport: { kind: "public", carrier } },
  });
  await page.goto("/despatch-guides");
  await expect(row(page, "T001-1").getByRole("link", { name: "Traslado N.º 1" })).toBeVisible();
  await page.getByRole("link", { name: "T001-1" }).click();
  await expect(region(page, "Transporte")).toContainText("Transportes Prueba S.A.C.");
  await expect(region(page, "Transporte")).toContainText("15123CNG");
  await expect(region(page, "Recorrido")).toContainText("Av. Norte 20 · Ancón, Lima, Lima");
  await expect(page.getByText("lo hace su traslado")).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Por facturar" })).toHaveCount(0);
  await region(page, "Resumen").getByRole("link", { name: "Traslado N.º 1" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Traslado N.º 1" })).toBeVisible();
});

test("without guides, without a connection, and those of another branch", async ({ page, tenant }) => {
  const { shop, issue } = await setUp(tenant);
  await page.goto("/despatch-guides");
  await expect(page.getByText("Todavía no hay guías")).toBeVisible();
  const id = await issue();
  await page.route("**/api/v1/despatch-guides/*", (route) => route.abort());
  await page.goto(`/despatch-guides/${id}`);
  await expect(page.getByText("No hay conexión")).toBeVisible();
  await page.unroute("**/api/v1/despatch-guides/*");
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Guía T001-1" })).toBeVisible();
  await tenant.signInAt([shop.north.id], "warehouse");
  await page.goto(`/despatch-guides/${id}`);
  await expect(page.getByText("No encontramos esta guía")).toBeVisible();
  await tenant.signInElsewhere();
  await page.goto(`/despatch-guides/${id}`);
  await expect(page.getByText("No encontramos esta guía")).toBeVisible();
  await page.goto("/despatch-guides/x");
  await expect(page.getByText("No encontramos esta guía")).toBeVisible();
});

test("printed with SUNAT's QR, alone on the paper, and only once it is accepted", async ({ page, tenant }) => {
  const { issue } = await setUp(tenant);
  // The dialog of the browser stops the page, so this only writes down what it would print.
  await page.addInitScript(() => {
    window.print = () => {
      const rule = [...document.querySelectorAll("style")].find((style) => style.textContent?.startsWith("@page"));
      document.body.setAttribute("data-printed", `${document.title} ${rule?.textContent}`);
    };
  });
  const paper = page.locator(".print-job");
  const printed = page.locator("body");
  const a4 = page.getByRole("button", { name: "Imprimir A4 o guardar PDF" });
  const id = await issue({ note: "Tocar el timbre" });
  await page.goto(`/despatch-guides/${id}`);
  await a4.click({ timeout: 30_000 });
  await expect(printed).toHaveAttribute("data-printed", /^\d{11}-09-T001-1 @page \{ size: A4/);
  await page.emulateMedia({ media: "print" });
  await expect(paper).toContainText("Guía de remisión electrónica remitente");
  await expect(paper).toContainText("Constructora Peñón S.A.");
  await expect(paper).toContainText("Av. Principal 100 · Lima, Lima, Lima");
  await expect(paper).toContainText("Jr. Obra 5 · Ancón, Lima, Lima");
  await expect(paper).toContainText("ABC123");
  await expect(paper).toContainText("Q87654321");
  await expect(paper).toContainText("1,200.5 kg");
  await expect(paper).toContainText("Caja de muestras");
  await expect(paper).toContainText("Tocar el timbre");
  await expect(paper.getByRole("img", { name: "Código QR de la guía", includeHidden: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toBeHidden();
  await page.emulateMedia({ media: null });
  await page.keyboard.press("Escape");
  await expect(paper).toHaveCount(0);
  await page.getByRole("button", { name: "Imprimir en 80 mm" }).click();
  await expect(printed).toHaveAttribute("data-printed", /size: 80mm \d{3}mm; margin: 0/);

  // SUNAT's answer comes without the address, or never came.
  let cdr = true;
  await page.route("**/sending", async (route) => {
    const response = await route.fetch();
    const { sending } = await response.json();
    const files = { ...sending.files, cdr };
    await route.fulfill({ response, json: { sending: { ...sending, files, qr: null } } });
  });
  await page.reload();
  await a4.click();
  await expect(paper).toContainText(/Sin código QR\..* indica el RUC \d{11} y la guía T001-1/);
  await expect(paper.locator("svg")).toHaveCount(0);
  cdr = false;
  await page.reload();
  await expect(page.getByText("Los productos no pueden salir sin ella.")).toBeVisible({ timeout: 30_000 });
  await expect(a4).toHaveCount(0);
  // Its QR could not be read: no paper without it.
  await page.unroute("**/sending");
  await page.route("**/sending", (route) => route.abort());
  await page.reload();
  await expect(page.getByRole("alert").filter({ hasText: "No se puede imprimir." })).toBeVisible({ timeout: 30_000 });
  await expect(a4).toHaveCount(0);
  await page.unroute("**/sending");
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(a4).toBeEnabled();

  const rejected = await issue({ note: "Frágil [sunat:rejected]" });
  await page.goto(`/despatch-guides/${rejected}`);
  await expect(page.getByText("no tiene validez")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: /Imprimir/ })).toHaveCount(0);
  await tenant.signIn("warehouse");
  await page.goto(`/despatch-guides/${id}`);
  await expect(a4).toBeEnabled();
});
