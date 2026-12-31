import type { Page } from "@playwright/test";
import type { PurchaseResponse, PurchasesResponse } from "@ticketya/erp-api/schemas/purchases";
import { comeBack, expect, leaveUnsaved, type Tenant, test } from "./helpers";
import { dayAgo, display, openBuyer } from "./purchase-data";

const main = (page: Page) => page.getByRole("main");
const field = (page: Page, label: string) => main(page).getByLabel(label, { exact: true });
const search = (page: Page) => field(page, "Agregar producto");
const line = (page: Page, name: string | RegExp) => page.getByRole("group", { name });
const total = (page: Page) => page.getByRole("status", { name: "Total" });
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const plain = async (promise: Promise<string | null>) => ((await promise) ?? "").replace(/\s/g, " ");
const totalText = (page: Page) => expect.poll(() => plain(total(page).textContent()));

/** Types, waits for the option and takes it with Enter. */
async function pick(page: Page, text: string, option: RegExp) {
  await page.keyboard.type(text);
  await expect(page.getByRole("listbox").getByRole("option", { name: option })).toBeVisible();
  await page.keyboard.press("Enter");
}

async function openForm(page: Page) {
  await page.goto("/purchases/new");
  await expect(field(page, "Proveedor")).toBeFocused();
}

async function enter(page: Page, ...texts: string[]) {
  for (const text of texts) {
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
  }
}

/** What a cash purchase asks. */
const paidWith = (page: Page, method = "Efectivo") => field(page, "Cómo la pagaste").selectOption({ label: method });

const saved = async (tenant: Tenant, page: Page) => {
  await expect(page).toHaveURL(/\/purchases\/[0-9a-f-]{36}$/);
  return (await tenant.read<PurchaseResponse>(`/api/v1/purchases/${page.url().split("/").at(-1)}`)).purchase;
};
const count = async (tenant: Tenant) => (await tenant.read<PurchasesResponse>("/api/v1/purchases")).total;

test("registers a purchase of 10 lines without the mouse", async ({ page, tenant }) => {
  const { add } = await openBuyer(tenant);
  const names = ["Alicate", "Brocha", "Candado", "Destornillador", "Escalera", "Foco", "Guantes", "Hacha", "Imán"];
  for (const name of names) await add(`${name} de prueba`);
  await openForm(page);
  await pick(page, "importadora", /Importadora/);
  await page.keyboard.press("Enter");
  await expect(field(page, "Tipo")).toBeFocused();
  await page.keyboard.press("Enter");
  // Days to pay, currency, warehouse and entry day stay as they are.
  await enter(page, "f001", "0012", display(dayAgo(1)), "30", "", "", "");
  await expect(search(page)).toBeFocused();
  for (const [index, name] of ["Clavo", ...names].entries()) {
    await pick(page, name.toLowerCase(), new RegExp(name));
    await expect(line(page, new RegExp(`^${index + 1}\\. ${name}`)).getByLabel("Cantidad")).toBeFocused();
    await enter(page, "10", "2.5");
    await expect(search(page)).toBeFocused();
  }
  await totalText(page).toBe("S/ 250.00");
  // Nothing more to add: discount, IGV and the button.
  await enter(page, "", "10", "");
  await totalText(page).toBe("S/ 240.00");
  await expect(page.getByRole("button", { name: "Registrar compra" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Factura F001-12")).toBeVisible();
  const purchase = await saved(tenant, page);
  expect(purchase).toMatchObject({
    status: "registered",
    total: "240.00",
    paymentTermDays: 30,
    // 10.00 with IGV.
    discount: "8.47",
    payments: [],
  });
  expect(purchase.lines).toHaveLength(10);
  // Going back does not open the form again.
  await page.goBack();
  await expect(heading(page, "Factura F001-12")).toHaveCount(0);
  await expect(main(page).getByLabel("Serie")).toHaveCount(0);
});

test("says at once that a document is repeated, and the API refuses it", async ({ page, tenant }) => {
  const { buy } = await openBuyer(tenant);
  await buy({ series: "F001", number: "500" });
  await page.goto("/purchases/new");
  await field(page, "Proveedor").click();
  await pick(page, "importadora", /Importadora/);
  await field(page, "Serie").fill("F001");
  await field(page, "Número").fill("0500");
  await expect(page.getByText("Ya está en otra compra:")).toBeVisible();
  await expect(page.getByRole("link", { name: "Factura F001-500" })).toBeVisible();
  await field(page, "Fecha de emisión").fill(display(dayAgo(0)));
  await paidWith(page);
  await search(page).click();
  await pick(page, "clavo", /Clavo/);
  await enter(page, "1", "2");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByText("Este documento del proveedor ya está en otra compra o borrador.")).toBeVisible();
  expect(await count(tenant)).toBe(1);
  // What was typed is still there, and with its right number it is saved.
  await field(page, "Número").fill("501");
  await expect(page.getByText("Ya está en otra compra:")).toHaveCount(0);
  await page.getByRole("button", { name: "Registrar compra" }).click();
  await expect(heading(page, "Factura F001-501")).toBeVisible();
});

test("a purchase in dollars uses the rate of its date, or the one typed", async ({ page, tenant }) => {
  const { nail } = await openBuyer(tenant);
  await tenant.write("PUT", `/api/v1/exchange-rates/${dayAgo(3)}`, { buy: "3.44", sell: "3.45" });
  await tenant.write("POST", "/api/v1/parties", {
    docType: "ruc",
    docNumber: "20999999043",
    name: "Dólar Import S.A.",
    isSupplier: true,
    supplierCurrency: "USD",
  });
  await openForm(page);
  await pick(page, "20999999043", /Dólar Import/);
  await expect(field(page, "Moneda")).toHaveValue("USD");
  await field(page, "Serie").fill("E001");
  await field(page, "Número").fill("9");
  await field(page, "Fecha de emisión").fill(display(dayAgo(3)));
  await paidWith(page, "Transferencia");
  await field(page, "N.º de operación (opcional)").fill("BCP 77");
  await expect(page.getByText(`Venta del ${display(dayAgo(3))}.`)).toBeVisible();
  await expect(field(page, "Tipo de cambio")).toHaveAttribute("placeholder", /^3\.450?$/);
  await search(page).click();
  await pick(page, "clavo", /Clavo/);
  await enter(page, "100", "1.77");
  await totalText(page).toBe("US$ 177.00");
  await field(page, "Tipo de cambio").fill("3,5");
  await page.getByRole("button", { name: "Registrar compra" }).click();
  await expect(heading(page, "Factura E001-9")).toBeVisible();
  const purchase = await saved(tenant, page);
  expect(purchase).toMatchObject({
    ...{ currency: "USD", total: "177.00", payable: { balance: "0.00" } },
    payments: [{ method: "transfer", reference: "BCP 77", amount: "177.00", paidDate: dayAgo(3) }],
  });
  expect(Number(purchase.exchangeRate)).toBe(3.5);
  expect(Number(purchase.lines[0]?.netCostPen)).toBe(5.25);
  expect(purchase.lines[0]?.productId).toBe(nail);
});

test("registers a supplier and a product without leaving the form", async ({ page, tenant }) => {
  await openBuyer(tenant);
  await page.goto("/purchases/new");
  await field(page, "Serie").fill("F002");
  await field(page, "Número").fill("8");
  await field(page, "Fecha de emisión").fill(display(dayAgo(0)));
  await paidWith(page);
  await field(page, "Proveedor").click();
  await page.keyboard.type("20999999043");
  await expect(page.getByText("Ningún proveedor coincide.")).toBeVisible();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Número", { exact: true })).toHaveValue("20999999043");
  await dialog.getByLabel("Razón social").fill("Nuevo Proveedor S.A.C.");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(field(page, "Proveedor")).toHaveValue("Nuevo Proveedor S.A.C.");

  await search(page).click();
  await page.keyboard.type("Taladro percutor");
  await expect(page.getByText("Ningún producto coincide.")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(dialog.getByLabel("Descripción")).toHaveValue("Taladro percutor");
  await dialog.getByLabel("Unidad").selectOption({ index: 1 });
  await dialog.getByRole("button", { name: "Registrar producto" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(line(page, /Taladro percutor/).getByLabel("Cantidad")).toBeFocused();
  await enter(page, "2", "150");
  await expect(field(page, "Serie")).toHaveValue("F002");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(heading(page, "Factura F002-8")).toBeVisible();
  expect(await saved(tenant, page)).toMatchObject({ total: "300.00", supplier: { name: "Nuevo Proveedor S.A.C." } });
});

test("warns of a cost far from the last one, only to who sees costs", async ({ page, tenant }) => {
  const { buy } = await openBuyer(tenant);
  await buy();
  const type = async (cost: string) => {
    await page.goto("/purchases/new");
    await search(page).click();
    await pick(page, "clavo", /Clavo/);
    await enter(page, "10", cost);
  };
  await type("23.6");
  const warning = page.getByText(/Subió 900%: el último costo fue S\/\s2\.36\./);
  await expect(warning).toBeVisible();
  await line(page, /Clavo/).getByLabel("Costo con IGV").fill("2.1");
  await expect(warning).toHaveCount(0);
  await tenant.signIn("warehouse");
  await page.reload({ waitUntil: "commit" }).catch(() => undefined);
  page.on("dialog", (dialog) => dialog.accept());
  await type("23.6");
  await expect(line(page, /Clavo/)).toBeVisible();
  await expect(warning).toHaveCount(0);
});

test("keeps a draft, goes on with it and registers it", async ({ page, tenant }) => {
  await openBuyer(tenant);
  await page.goto("/purchases");
  await page.getByRole("link", { name: "Registrar compra" }).click();
  await search(page).click();
  await pick(page, "clavo", /Clavo/);
  await enter(page, "7");
  await page.getByRole("button", { name: "Guardar borrador" }).click();
  await expect(heading(page, "Factura sin número")).toBeVisible();
  expect(await saved(tenant, page)).toMatchObject({ status: "draft", supplier: null });
  await page.getByRole("link", { name: "Continuar" }).click();
  await expect(line(page, /Clavo/).getByLabel("Cantidad")).toHaveValue("7");
  // Registering asks for what is missing and marks it.
  await page.getByRole("button", { name: "Registrar compra" }).click();
  for (const text of [
    "Elige el proveedor.",
    "Escribe la serie, como F001.",
    "Escribe el costo.",
    "Elige cómo la pagaste.",
  ]) {
    await expect(page.getByText(text)).toBeVisible();
  }
  await expect(field(page, "Proveedor")).toBeFocused();
  await pick(page, "importadora", /Importadora/);
  await field(page, "Serie").fill("F001");
  await field(page, "Número").fill("3");
  await field(page, "Fecha de emisión").fill(display(dayAgo(0)));
  await paidWith(page);
  await line(page, /Clavo/).getByLabel("Costo con IGV").fill("2");
  await page.getByRole("button", { name: "Registrar compra" }).click();
  await expect(heading(page, "Factura F001-3")).toBeVisible();
  const { id, status } = await saved(tenant, page);
  expect(status).toBe("registered");
  expect(await count(tenant)).toBe(1);
  await page.goto(`/purchases/${id}/edit`);
  await expect(page.getByText("Ya no es un borrador")).toBeVisible();
});

test("costs are typed with IGV, add up to what was paid and come back the same", async ({ page, tenant }) => {
  await openBuyer(tenant);
  await openForm(page);
  await search(page).click();
  await pick(page, "clavo", /Clavo/);
  // 8.47 and its 18%, 1.52, would add up to 9.99.
  await enter(page, "1", "10");
  await totalText(page).toBe("S/ 10.00");
  await expect(field(page, "IGV incluido (18%)")).toHaveAttribute("placeholder", "1.53");
  await field(page, "Descuento").fill("0.5");
  await page.getByRole("button", { name: "Guardar borrador" }).click();
  await expect(heading(page, "Factura sin número")).toBeVisible();
  await expect.poll(() => plain(main(page).textContent())).toContain("Descuento- S/ 0.50");
  await expect(main(page).getByRole("cell", { name: /^S\/\s10\.00$/ })).toBeVisible();
  await page.getByRole("link", { name: "Continuar" }).click();
  await expect(line(page, /Clavo/).getByLabel("Costo con IGV")).toHaveValue("10.00");
  await expect(field(page, "Descuento")).toHaveValue("0.50");
  await expect(field(page, "IGV incluido (18%)")).toHaveValue("");
  await field(page, "Descuento").fill("");
  await field(page, "Proveedor").click();
  await pick(page, "importadora", /Importadora/);
  await field(page, "Serie").fill("F001");
  await field(page, "Número").fill("88");
  await field(page, "Fecha de emisión").fill(display(dayAgo(0)));
  await paidWith(page);
  await page.getByRole("button", { name: "Registrar compra" }).click();
  await expect(heading(page, "Factura F001-88")).toBeVisible();
  expect(await saved(tenant, page)).toMatchObject({ base: "8.47", igv: "1.53", total: "10.00" });
});

test("a draft that someone else changed is not overwritten", async ({ page, tenant }) => {
  const { buy, center, nail } = await openBuyer(tenant);
  const draft = await buy({ draft: true });
  await page.clock.install();
  await page.goto(`/purchases/${draft.id}/edit`);
  await line(page, /Clavo/).getByLabel("Cantidad").fill("99");
  const lines = [{ productId: nail, quantity: "5", unitCost: "2" }];
  const theirs = { draft: true, warehouseId: center.warehouseId, updatedAt: draft.updatedAt, lines };
  await tenant.write("PUT", `/api/v1/purchases/${draft.id}`, theirs);
  await page.getByRole("button", { name: "Guardar borrador" }).click();
  await expect(page.getByText("Alguien cambió este borrador")).toBeVisible();
  // Nor the second time, after looking at something else.
  await comeBack(page);
  await expect(line(page, /Clavo/).getByLabel("Cantidad")).toHaveValue("99");
  await page.getByRole("button", { name: "Guardar borrador" }).click();
  await expect(page.getByText("Alguien cambió este borrador")).toBeVisible();
  const { purchase } = await tenant.read<PurchaseResponse>(`/api/v1/purchases/${draft.id}`);
  expect(Number(purchase.lines[0]?.quantity)).toBe(5);
});

test("a save whose answer was lost is not registered twice", async ({ page, tenant }) => {
  await openBuyer(tenant);
  await openForm(page);
  await pick(page, "importadora", /Importadora/);
  await field(page, "Serie").fill("F001");
  await field(page, "Número").fill("44");
  await field(page, "Fecha de emisión").fill(display(dayAgo(0)));
  await paidWith(page);
  await search(page).click();
  await pick(page, "clavo", /Clavo/);
  await enter(page, "1", "2");
  await page.route("**/api/v1/purchases", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fetch();
    await route.abort();
  });
  await page.getByRole("button", { name: "Registrar compra" }).click();
  await expect(page.getByText("No hay conexión con el servidor. Revisa tu internet.")).toBeVisible();
  await page.unroute("**/api/v1/purchases");
  await page.getByRole("button", { name: "Registrar compra" }).click();
  await expect(heading(page, "Factura F001-44")).toBeVisible();
  expect(await count(tenant)).toBe(1);
});

test("asks before leaving with something typed", async ({ page, tenant }) => {
  await openBuyer(tenant);
  await page.goto("/purchases/new");
  await field(page, "Serie").fill("F001");
  await page.getByRole("link", { name: "Clientes" }).click();
  await expect(page.getByText("¿Sales sin guardar?")).toBeVisible();
  await page.getByRole("button", { name: "Seguir editando" }).click();
  await expect(field(page, "Serie")).toHaveValue("F001");
  await page.getByRole("link", { name: "Clientes" }).click();
  await leaveUnsaved(page);
  await expect(heading(page, "Clientes")).toBeVisible();
});

test("goes into the chosen branch, and what was typed survives changing it", async ({ page, tenant }) => {
  const { north } = await openBuyer(tenant);
  await openForm(page);
  await pick(page, "importadora", /Importadora/);
  await field(page, "Serie").fill("F001");
  await field(page, "Número").fill("70");
  await field(page, "Fecha de emisión").fill(display(dayAgo(0)));
  await paidWith(page);
  await search(page).click();
  await pick(page, "clavo", /Clavo/);
  await enter(page, "1", "2");
  const branch = page.getByLabel("Sucursal", { exact: true });
  await branch.selectOption({ label: "Todas las sucursales" });
  await expect(page.getByText("No se puede guardar aquí")).toBeVisible();
  await page.getByRole("button", { name: "Registrar compra" }).click();
  await expect(field(page, "Serie")).toHaveValue("F001");
  expect(await count(tenant)).toBe(0);
  await branch.selectOption({ label: "Norte" });
  await expect(page.getByText("Sucursal Norte.")).toBeVisible();
  await page.getByRole("button", { name: "Registrar compra" }).click();
  await expect(heading(page, "Factura F001-70")).toBeVisible();
  expect(await saved(tenant, page)).toMatchObject({ branchId: north.id, warehouseId: north.warehouseId });
});

test("the accountant only reads, and sellers see nothing", async ({ page, tenant }) => {
  const { buy } = await openBuyer(tenant);
  const draft = await buy({ draft: true });
  await tenant.signIn("accountant");
  await page.goto(`/purchases/${draft.id}`);
  await expect(page.getByText("Es un borrador")).toBeVisible();
  await expect(page.getByRole("link", { name: "Continuar" })).toHaveCount(0);
  for (const path of ["/purchases/new", `/purchases/${draft.id}/edit`]) {
    await page.goto(path);
    await expect(page.getByText("No puedes registrar compras")).toBeVisible();
  }
});

test("trying a draft again after a failure never registers it", async ({ page, tenant }) => {
  await openBuyer(tenant);
  await openForm(page);
  await search(page).click();
  await pick(page, "clavo", /Clavo/);
  await enter(page, "3", "2");
  await page.route("**/api/v1/purchases", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );
  await page.getByRole("button", { name: "Guardar borrador" }).press("Enter");
  await expect(page.getByText("No hay conexión con el servidor. Revisa tu internet.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Guardar borrador" })).toBeFocused();
  await page.unroute("**/api/v1/purchases");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Todavía no ingresó stock ni generó una deuda.")).toBeVisible();
  expect(await saved(tenant, page)).toMatchObject({ status: "draft" });
});

test("the currency chosen by hand stays when the supplier is chosen", async ({ page, tenant }) => {
  await openBuyer(tenant);
  await openForm(page);
  await field(page, "Moneda").selectOption({ label: "Dólares" });
  await field(page, "Proveedor").click();
  await pick(page, "importadora", /Importadora/);
  await expect(field(page, "Proveedor")).toHaveValue("Importadora Prueba S.A.");
  await expect(field(page, "Moneda")).toHaveValue("USD");
});

test("a product that was typed and not chosen is not left out", async ({ page, tenant }) => {
  await openBuyer(tenant);
  await openForm(page);
  await search(page).click();
  await page.keyboard.type("Taladro");
  // By role it is hidden while the list is open.
  await page.locator("button", { hasText: "Guardar borrador" }).click();
  await expect(page.getByText("Elige un producto de la lista, o borra lo que escribiste.")).toBeVisible();
  expect(await count(tenant)).toBe(0);
  // The button takes what was typed, and cancelling keeps it.
  await page.getByRole("button", { name: "Nuevo producto" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Descripción")).toHaveValue("Taladro");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(search(page)).toHaveValue("Taladro");
  await page.getByRole("button", { name: "Nuevo producto" }).click();
  await dialog.getByLabel("Unidad").selectOption({ index: 1 });
  await dialog.getByRole("button", { name: "Registrar producto" }).click();
  await expect(line(page, /Taladro/).getByLabel("Cantidad")).toBeFocused();
  await expect(search(page)).toHaveValue("");
});

test("a product whose answer was lost is not registered twice", async ({ page, tenant }) => {
  await openBuyer(tenant);
  await openForm(page);
  await page.getByRole("button", { name: "Nuevo producto" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Descripción").fill("Taladro percutr");
  await dialog.getByLabel("Unidad").selectOption({ index: 1 });
  await page.route("**/api/v1/products", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await dialog.getByRole("button", { name: "Registrar producto" }).click();
  await expect(dialog.getByText("No hay conexión con el servidor. Revisa tu internet.")).toBeVisible();
  await page.unroute("**/api/v1/products");
  await dialog.getByLabel("Descripción").fill("Taladro percutor");
  await dialog.getByRole("button", { name: "Registrar producto" }).click();
  await expect(dialog.getByText("El producto ya se registró con lo que escribiste antes.")).toBeVisible();
  const { total: products } = await tenant.read<{ total: number }>("/api/v1/products?q=taladro");
  expect(products).toBe(1);
});

test("a draft of a branch where they only look cannot be changed", async ({ page, tenant }) => {
  const { buy, center, north } = await openBuyer(tenant);
  const draft = await buy({ draft: true, warehouseId: north.warehouseId });
  await tenant.signInAt([center.id], "warehouse", "accountant");
  await page.goto(`/purchases/${draft.id}`);
  await expect(page.getByText("Es un borrador")).toBeVisible();
  await expect(page.getByRole("link", { name: "Continuar" })).toHaveCount(0);
  await page.goto(`/purchases/${draft.id}/edit`);
  await expect(page.getByText("No puedes cambiar este borrador")).toBeVisible();
});

test("opens after the settings looked for a rate that does not exist", async ({ page, tenant }) => {
  await openBuyer(tenant);
  await page.goto("/settings/exchange-rates");
  await page.getByRole("button", { name: "Registrar tipo de cambio" }).click();
  await expect(page.getByRole("dialog").getByLabel("Compra")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Compras" }).click();
  await page.getByRole("link", { name: "Registrar compra" }).click();
  await expect(field(page, "Proveedor")).toBeFocused();
  await field(page, "Moneda").selectOption({ label: "Dólares" });
  await expect(page.getByText(/tipo de cambio/).first()).toBeVisible();
  await expect(field(page, "Tipo de cambio")).toBeVisible();
});

test("a draft whose answer was lost is registered once", async ({ page, tenant }) => {
  const { buy } = await openBuyer(tenant);
  const draft = await buy({ draft: true, series: "F001", number: "61" });
  await page.goto(`/purchases/${draft.id}/edit`);
  await expect(line(page, /Clavo/)).toBeVisible();
  await paidWith(page);
  await page.route(`**/api/v1/purchases/${draft.id}`, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await page.getByRole("button", { name: "Registrar compra" }).click();
  await expect(page.getByText("No hay conexión con el servidor. Revisa tu internet.")).toBeVisible();
  await page.unroute(`**/api/v1/purchases/${draft.id}`);
  await page.getByRole("button", { name: "Registrar compra" }).click();
  await expect(heading(page, "Factura F001-61")).toBeVisible();
  expect(await saved(tenant, page)).toMatchObject({ status: "registered" });
});

test("a draft of a closed warehouse asks for another one", async ({ page, tenant }) => {
  const { buy, center } = await openBuyer(tenant);
  const data = { branchId: center.id, name: "Depósito 2" };
  const { warehouse } = await tenant.write<{ warehouse: { id: string } }>("POST", "/api/v1/warehouses", data);
  const draft = await buy({ draft: true, warehouseId: warehouse.id });
  await tenant.write("PATCH", `/api/v1/warehouses/${warehouse.id}`, { active: false });
  await page.goto(`/purchases/${draft.id}/edit`);
  await expect(page.getByText("El de este borrador está cerrado: elige otro.")).toBeVisible();
  await paidWith(page, "Todavía no la pago");
  await page.getByRole("button", { name: "Registrar compra" }).click();
  await expect(page.getByText("Elige el almacén.")).toBeVisible();
  await expect(field(page, "Almacén")).toBeFocused();
  await field(page, "Almacén").selectOption({ label: "Almacén principal" });
  await page.getByRole("button", { name: "Registrar compra" }).click();
  await expect(page.getByText("Ingreso al almacén")).toBeVisible();
  expect(await saved(tenant, page)).toMatchObject({ status: "registered", warehouseId: center.warehouseId });
});

test("asks whether a count already had the goods", async ({ page, tenant }) => {
  const { nail, center } = await openBuyer(tenant);
  const stock = async () => {
    const { warehouses } = await tenant.read<{ warehouses: { warehouseId: string; quantity: string }[] }>(
      `/api/v1/stock/${nail}`,
    );
    return Number(warehouses.find(({ warehouseId }) => warehouseId === center.warehouseId)?.quantity ?? 0);
  };
  const { count: started } = await tenant.write<{ count: { id: string } }>("POST", "/api/v1/stock-counts", {
    warehouseId: center.warehouseId,
  });
  await tenant.write("PUT", `/api/v1/stock-counts/${started.id}/lines`, {
    lines: [{ productId: nail, quantity: "10" }],
  });
  await tenant.write("POST", `/api/v1/stock-counts/${started.id}/apply`);
  const dialog = page.getByRole("dialog", { name: "¿Ya habían llegado cuando los contaron?" });
  const fill = async (number: string) => {
    await openForm(page);
    await pick(page, "importadora", /Importadora/);
    await field(page, "Serie").fill("F001");
    await field(page, "Número").fill(number);
    await field(page, "Fecha de emisión").fill(display(dayAgo(0)));
    await paidWith(page);
    await search(page).click();
    await pick(page, "clavo", /Clavo/);
    await enter(page, "10", "2");
    await page.getByRole("button", { name: "Registrar compra" }).click();
    await expect(dialog.getByText(/Conteo N.º 1/)).toBeVisible();
  };
  await fill("1");
  await dialog.getByLabel("Sí, ya estaba").check();
  const answered = page.waitForRequest((request) => request.method() === "POST" && /\/purchases$/.test(request.url()));
  await dialog.getByRole("button", { name: "Registrar" }).click();
  // Left empty, but the answer is about that day, also if it comes after midnight.
  expect((await answered).postDataJSON()).toMatchObject({ receivedDate: dayAgo(0) });
  await expect(heading(page, "Factura F001-1")).toBeVisible();
  expect(await stock()).toBe(10);
  // Those that came after it do add up.
  await fill("2");
  await dialog.getByLabel("No, todavía no").check();
  await dialog.getByRole("button", { name: "Registrar" }).click();
  await expect(heading(page, "Factura F001-2")).toBeVisible();
  expect(await stock()).toBe(20);
});

test("a result that comes late does not take the keyboard from another field", async ({ page, tenant }) => {
  await openBuyer(tenant);
  await openForm(page);
  await page.route("**/api/v1/products?*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await search(page).click();
  await page.keyboard.type("clavo");
  const answered = page.waitForResponse(/\/products\?q=clavo/);
  await page.keyboard.press("Enter");
  await field(page, "Descuento").focus();
  await answered;
  await page.keyboard.type("1234");
  await expect(field(page, "Descuento")).toHaveValue("1234");
  await expect(line(page, /Clavo/)).toHaveCount(0);
});

test("a draft is registered before its warehouses load", async ({ page, tenant }) => {
  const { buy } = await openBuyer(tenant);
  const draft = await buy({ draft: true });
  let load = () => {};
  const held = new Promise<void>((resolve) => {
    load = resolve;
  });
  await page.route(/\/api\/v1\/warehouses(\?|$)/, async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  await page.goto(`/purchases/${draft.id}/edit`);
  await expect(line(page, /Clavo/)).toBeVisible();
  await expect(field(page, "Almacén").locator("option", { hasText: "principal" })).toHaveCount(0);
  await paidWith(page);
  await page.getByRole("button", { name: "Registrar compra" }).click();
  await expect(page.getByText("Ingreso al almacén")).toBeVisible();
  load();
  expect(await saved(tenant, page)).toMatchObject({ status: "registered" });
});
