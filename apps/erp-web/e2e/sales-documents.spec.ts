import type { Page } from "@playwright/test";
import { toLimaDateString } from "@ticketya/shared";
import { expect, type Tenant, test } from "./helpers";
import { openShop } from "./stock-data";

const row = (page: Page, number: string) => page.getByRole("row").filter({ hasText: number });
const totals = (page: Page) => page.getByRole("region", { name: "Totales" });

/** Two branches with stock, and three documents: on credit, in dollars, and at once in the other branch. */
async function setUp(tenant: Tenant) {
  const shop = await openShop(tenant);
  const nail = await shop.add("Clavo de acero", { sku: "CLA-2", listPrice: "10" });
  await shop.move(nail, shop.center.warehouseId, "adjustment", "50");
  const { party } = await tenant.write<{ party: { id: string } }>("POST", "/api/v1/parties", {
    isCustomer: true,
    docType: "ruc",
    docNumber: "20999999027",
    name: "Constructora Peñón S.A.",
    paymentTermDays: 30,
    creditLimit: "1000",
  });
  await tenant.write("PUT", `/api/v1/exchange-rates/${toLimaDateString(new Date())}`, { buy: "3.7", sell: "3.75" });
  const cash = { condition: "cash", payments: [{ method: "wallet", reference: "0099" }] };
  const issue = async (data: object) => {
    const body = { branchId: shop.center.id, customerId: party.id, payment: cash, ...data };
    return (await tenant.write<{ document: { id: string } }>("POST", "/api/v1/sales-documents", body)).document.id;
  };
  const lines = [
    { productId: nail, quantity: "3", unitPrice: "10" },
    { description: "Corte", unit: "ZZ", quantity: "1", unitPrice: "20" },
  ];
  const onCredit = await issue({ type: "factura", lines, payment: { condition: "credit" } });
  const inDollars = await issue({ type: "factura", currency: "USD", lines });
  await issue({ type: "boleta", customerId: null, branchId: shop.north.id, lines });
  return { onCredit, inDollars };
}

test("lists the documents of the branch with their totals, and finds them", async ({ page, tenant }) => {
  await setUp(tenant);
  await page.goto("/sales");
  await expect(row(page, "F001-1")).toContainText("Constructora Peñón S.A.");
  await expect(row(page, "F001-1")).toContainText("Por cobrar");
  await expect(row(page, "F001-2")).toContainText("US$ 50.00");
  await expect(row(page, "F001-2")).toContainText("Pagado");
  await expect(row(page, "B002-1")).toHaveCount(0);
  await expect(totals(page)).toContainText("Vendido en solesS/ 50.00");
  await expect(totals(page)).toContainText("Vendido en dólaresUS$ 50.00");

  const search = page.getByRole("searchbox");
  await search.fill("F001-2");
  await expect(row(page, "F001-1")).toHaveCount(0);
  await expect(row(page, "F001-2")).toBeVisible();
  // Without the accent.
  await search.fill("penon");
  await expect(row(page, "F001-1")).toBeVisible();
  await search.fill("nadie");
  await expect(page.getByText("No hay resultados")).toBeVisible();
  await page.getByRole("button", { name: "Quitar filtros" }).click();
  await page.getByLabel("Pago").selectOption("Por cobrar");
  await expect(row(page, "F001-2")).toHaveCount(0);
  await expect(row(page, "F001-1")).toBeVisible();
  await page.getByRole("button", { name: "Quitar filtros" }).click();

  await page.getByLabel("Sucursal").selectOption("Todas las sucursales");
  await expect(row(page, "B002-1")).toContainText("Norte");
  await expect(row(page, "B002-1")).toContainText("Sin datos");
  await expect(totals(page)).toContainText("S/ 100.00");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar a Excel" }).click();
  expect((await download).suggestedFilename()).toBe("ventas todas las sucursales.xlsx");
});

test("a document with its lines, payment and stock, as SUNAT accepts it", async ({ page, tenant }) => {
  await setUp(tenant);
  await page.goto("/sales");
  await page.getByRole("link", { name: "F001-1" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Factura F001-1" })).toBeVisible();
  // The one of the e2e is a fake. The screen learns it without a reload.
  await expect(page.getByText("Aceptado", { exact: true })).toBeVisible();
  await expect(page.getByText("Sin producto: por revisar")).toBeVisible();
  await expect(page.getByText("Al crédito")).toBeVisible();
  await expect(page.getByRole("list", { name: "Cuotas" })).toContainText("S/ 50.00");
  const move = page.getByRole("row").filter({ hasText: "Venta" });
  await expect(move).toContainText("-3");
  await expect(move).toContainText("47");
  // From the stock back to the document.
  await move.getByRole("link", { name: "Clavo de acero" }).click();
  await page.getByRole("link", { name: "Factura F001-2" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Factura F001-2" })).toBeVisible();
  await expect(page.getByText("S/ 3.75", { exact: false })).toBeVisible();
  await expect(page.getByRole("list", { name: "Pagos" })).toContainText("Billetera digital · N.º 0099");
});

/** A boleta in the first branch. The fake SUNAT answers what the line asks for. */
async function issueFor(tenant: Tenant, scenario: string) {
  const { branches } = await tenant.read<{ branches: { id: string }[] }>("/api/v1/branches");
  const lines = [{ description: `Taladro [sunat:${scenario}]`, quantity: "1", unitPrice: "118" }];
  const payment = { condition: "cash", payments: [{ method: "cash" }] };
  const body = { branchId: branches[0]?.id, type: "boleta", customerId: null, lines, payment };
  return (await tenant.write<{ document: { id: string } }>("POST", "/api/v1/sales-documents", body)).document.id;
}

test("what happened with SUNAT, its files, and sending it again", async ({ page, tenant }) => {
  await setUp(tenant);
  const history = page.getByRole("list", { name: "Historial de envíos" });
  const again = page.getByRole("button", { name: /otra vez/ });

  const rejected = await issueFor(tenant, "rejected");
  await page.goto(`/sales/${rejected}`);
  await expect(history).toContainText("SUNAT lo rechazó");
  await expect(history).toContainText("Respuesta de SUNAT");
  await expect(page.getByText("El dueño puede cerrarlo en «Comprobantes por revisar»")).toBeVisible();
  await expect(again).toHaveCount(0);
  for (const [button, file] of [
    ["Descargar XML", /^\d{11}-03-B001-1\.xml$/],
    ["Descargar CDR", /^R-\d{11}-03-B001-1\.zip$/],
  ] as const) {
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: button }).click();
    expect((await download).suggestedFilename()).toMatch(file);
  }
  await page.route("**/sending/xml", (route) => route.abort());
  await page.getByRole("button", { name: "Descargar XML" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "No hay conexión" })).toBeVisible();

  const waiting = await issueFor(tenant, "unavailable");
  await page.goto(`/sales/${waiting}`);
  await expect(history.getByRole("listitem")).toHaveCount(1, { timeout: 20_000 });
  await expect(history).toContainText("SUNAT no lo recibió");
  await expect(page.getByText("Próximo intento")).toBeVisible();
  await expect(page.getByRole("button", { name: "Descargar CDR" })).toHaveCount(0);
  await again.click();
  await expect(history.getByRole("listitem")).toHaveCount(2, { timeout: 20_000 });

  await tenant.signIn("accountant");
  await page.reload();
  await expect(history.getByRole("listitem")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Descargar XML" })).toBeVisible();
  await expect(again).toHaveCount(0);
  await tenant.signIn("warehouse");
  await page.reload();
  await expect(page.getByText("Movimientos de stock")).toBeVisible();
  await expect(page.getByText("Envío a SUNAT")).toHaveCount(0);
});

test("does not offer what cannot be done: paused, of another document, or of a branch only to read", async ({
  page,
  tenant,
}) => {
  await setUp(tenant);
  const { branches } = await tenant.read<{ branches: { id: string }[] }>("/api/v1/branches");
  const again = page.getByRole("button", { name: /otra vez/ });

  const waiting = await issueFor(tenant, "unavailable");
  await tenant.signInAt([branches[1]?.id as string], "sales", "accountant");
  await page.goto(`/sales/${waiting}`);
  await expect(page.getByText("SUNAT todavía no lo acepta")).toBeVisible({ timeout: 20_000 });
  await expect(again).toHaveCount(0);

  await tenant.signIn("owner");
  const conflict = await issueFor(tenant, "conflict");
  await page.goto(`/sales/${conflict}`);
  await expect(page.getByText("SUNAT tiene otro comprobante con este número")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Descargar XML" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Descargar CDR" })).toHaveCount(0);

  // The screen is open when the sending is paused.
  const blocked = await issueFor(tenant, "account_blocked");
  await page.goto(`/sales/${blocked}`);
  await expect(page.getByText("Se enviará cuando se reanude el envío.")).toBeVisible({ timeout: 20_000 });
  await expect(again).toHaveCount(0);
});

test("a credit note is taken off what was sold, and leads to what it credits", async ({ page, tenant }) => {
  const { inDollars } = await setUp(tenant);
  type Status = { document: { status: string } };
  await expect
    .poll(async () => (await tenant.read<Status>(`/api/v1/sales-documents/${inDollars}`)).document.status, {
      timeout: 20_000,
    })
    .toBe("accepted");
  await tenant.write("POST", `/api/v1/sales-documents/${inDollars}/credit-notes`, {
    reasonCode: "07",
    reason: "Devolvió uno",
    returnsGoods: true,
    lines: [{ position: 1, quantity: "1" }],
  });
  await page.goto("/sales");
  await expect(row(page, "FC01-1")).toContainText("Nota de crédito");
  await expect(row(page, "FC01-1")).toContainText(/-.*10\.00/);
  await expect(totals(page)).toContainText("Vendido en dólaresUS$ 40.00");
  await page.getByRole("link", { name: "FC01-1" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Nota de crédito de factura FC01-1" })).toBeVisible();
  await expect(page.getByText("Devolvió uno")).toBeVisible();
  await expect(page.getByRole("list", { name: "Historial de envíos" })).toContainText("SUNAT lo aceptó", {
    timeout: 20_000,
  });
  await expect(page.getByRole("button", { name: "Descargar CDR" })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "F001-2" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Factura F001-2" })).toBeVisible();
});

test("printed in A4 and in 80 mm, alone on the paper and only while it is worth something", async ({
  page,
  tenant,
}) => {
  await setUp(tenant);
  // The dialog of the browser stops the page, so this only writes down what it would print.
  await page.addInitScript(() => {
    window.print = () => {
      const rule = [...document.querySelectorAll("style")].find((style) => style.textContent?.startsWith("@page"));
      document.body.setAttribute("data-printed", `${document.title} ${rule?.textContent}`);
    };
  });
  const id = await issueFor(tenant, "accepted");
  await page.goto(`/sales/${id}`);
  const paper = page.locator(".print-job");
  const printed = page.locator("body");
  await page.getByRole("button", { name: "Imprimir A4 o guardar PDF" }).click({ timeout: 20_000 });
  await expect(printed).toHaveAttribute("data-printed", /^\d{11}-03-B001-1 @page \{ size: A4/);
  await page.emulateMedia({ media: "print" });
  await expect(paper).toContainText("Boleta de venta electrónica");
  await expect(paper).toContainText("SON CIENTO DIECIOCHO CON 00/100 SOLES");
  await expect(paper).toContainText("Representación impresa de la boleta de venta electrónica.");
  await expect(paper).toContainText(/Resumen: \S{20,}/);
  await expect(paper.locator("svg")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toBeHidden();

  await page.emulateMedia({ media: null });
  await expect(page.getByText("impreso en A4")).toBeVisible();
  // It stays while the dialog may still need it, and goes away with the next touch.
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await expect(paper).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(paper).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page).not.toHaveTitle(/B001-1/);
  await page.emulateMedia({ media: null });
  await page.getByRole("button", { name: "Imprimir en 80 mm" }).click();
  await expect(printed).toHaveAttribute("data-printed", /size: 80mm \d{3}mm; margin: 0/);
  await page.evaluate(() => document.body.removeAttribute("data-printed"));
  await page.getByRole("button", { name: "Imprimir en 80 mm" }).click();
  await expect(printed).toHaveAttribute("data-printed", /size: 80mm/);

  await expect(page.getByText("impreso en A4, y 2 veces más")).toBeVisible();

  // After a slow answer the browser would refuse, so it asks for another touch.
  await page.evaluate(() => {
    document.body.removeAttribute("data-printed");
    Object.defineProperty(navigator, "userActivation", { value: { isActive: false }, configurable: true });
  });
  await page.getByRole("button", { name: "Imprimir en 80 mm" }).click();
  await expect(page.getByRole("button", { name: "Imprimir ahora" })).toBeVisible();
  await expect(printed).not.toHaveAttribute("data-printed");
  await page.getByRole("button", { name: "Imprimir ahora" }).click();
  await expect(printed).toHaveAttribute("data-printed", /size: 80mm/);

  // What cannot be written down is not printed.
  await page.evaluate(() => document.body.removeAttribute("data-printed"));
  await page.route("**/deliveries", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );
  await page.getByRole("button", { name: "Imprimir A4 o guardar PDF" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "No se imprimió." })).toBeVisible();
  await expect(printed).not.toHaveAttribute("data-printed");

  await page.goto(`/sales/${await issueFor(tenant, "rejected")}`);
  await expect(page.getByText("No es válido y su número")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Todavía no", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Imprimir/ })).toHaveCount(0);
  await tenant.signIn("warehouse");
  await page.goto(`/sales/${id}`);
  await expect(page.getByText("Movimientos de stock")).toBeVisible();
  await expect(page.getByRole("button", { name: /Imprimir/ })).toHaveCount(0);
});

test("what is not there, or not theirs, and a list that fails", async ({ page, tenant }) => {
  const { onCredit } = await setUp(tenant);
  await page.goto("/sales/x");
  await expect(page.getByText("No encontramos este comprobante")).toBeVisible();
  await tenant.signIn("warehouse");
  await page.goto(`/sales/${onCredit}`);
  await expect(page.getByRole("heading", { level: 1, name: "Factura F001-1" })).toBeVisible();
  await page.route("**/api/v1/sales-documents/search", (route) => route.abort());
  await page.getByRole("link", { name: "Ventas" }).first().click();
  await expect(page.getByText("No se pudo cargar la información")).toBeVisible();
  await page.unroute("**/api/v1/sales-documents/search");
  await page.getByRole("button", { name: "Reintentar" }).click();
  await expect(row(page, "F001-1")).toBeVisible();
});
