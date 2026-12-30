import type { Page } from "@playwright/test";
import type { PartyResponse } from "@ticketya/erp-api/schemas/parties";
import { isValidRuc } from "@ticketya/shared";
import { COMPANY, comeBack, expect, leaveUnsaved, type Tenant, test } from "./helpers";

/** A valid RUC. The lookup of development chooses its answer by the last three digits given here. */
function ruc(digits: string) {
  const start = `20${digits.padStart(8, "9")}`;
  return Array.from({ length: 10 }, (_, digit) => `${start}${digit}`).find(isValidRuc) as string;
}
const FOUND = ruc("99999123");
const CLOSED = ruc("99999300");
const MISSING = ruc("99999404");
const DOWN = ruc("99999500");

const alert = (page: Page, text: string) => page.getByRole("alert").filter({ hasText: text });
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const dialogOf = (page: Page) => page.getByRole("dialog");

async function register(tenant: Tenant, party: object) {
  return (await tenant.write<PartyResponse>("POST", "/api/v1/parties", party)).party.id;
}
const read = async (tenant: Tenant, id: string) => (await tenant.read<PartyResponse>(`/api/v1/parties/${id}`)).party;
const idIn = (page: Page) => new URL(page.url()).pathname.split("/").at(-1) as string;

/** Opens the form of the list. */
async function openNew(page: Page, path = "/customers") {
  await page.goto(path);
  await page.getByRole("button", { name: path === "/customers" ? "Nuevo cliente" : "Nuevo proveedor" }).click();
  await expect(dialogOf(page).getByLabel("Número", { exact: true })).toBeFocused();
  return dialogOf(page);
}

test.beforeEach(async ({ tenant }) => {
  await tenant.write("POST", "/api/v1/company", COMPANY);
});

test("typing a RUC fills in the form, and it is saved after a review", async ({ page, tenant }) => {
  const dialog = await openNew(page);
  await page.keyboard.type(FOUND);
  await expect(dialog.getByLabel("Razón social")).toHaveValue("EMPRESA DE PRUEBA 123 S.A.C.");
  await expect(dialog.getByLabel("Dirección fiscal")).toHaveValue("AV. EJEMPLO 123, LIMA - LIMA - LIMA");
  await expect(dialog.getByLabel("Distrito")).toHaveValue("Lima, Lima, Lima");
  await expect(dialog.getByText("Datos de SUNAT. Revísalos antes de guardar.")).toBeVisible();
  await dialog.getByLabel("Teléfono").fill("999 888 777");
  await dialog.getByLabel("Días de crédito").fill("30");
  await dialog.getByLabel("Límite de crédito").fill("5,000.5");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(heading(page, "EMPRESA DE PRUEBA 123 S.A.C.")).toBeVisible();
  await expect(page.getByText("30 días, hasta S/ 5,000.50")).toBeVisible();
  await expect(page.getByText("ACTIVO, HABIDO")).toBeVisible();
  expect(await read(tenant, idIn(page))).toMatchObject({
    docNumber: FOUND,
    ubigeo: "150101",
    contactPhone: "999 888 777",
    creditLimit: "5000.50",
    isCustomer: true,
    isSupplier: false,
  });
  await page.getByRole("main").getByRole("link", { name: "Clientes" }).click();
  await expect(page.getByRole("link", { name: "EMPRESA DE PRUEBA 123 S.A.C." })).toBeVisible();
});

test("a DNI fills in the name, and cannot be a supplier", async ({ page }) => {
  const dialog = await openNew(page);
  await dialog.getByLabel("Documento").selectOption("DNI");
  await dialog.getByLabel("Número", { exact: true }).fill("12345678");
  await expect(dialog.getByLabel("Nombre completo")).toHaveValue("PERSONA DE PRUEBA 678");
  await expect(dialog.getByText("Datos de RENIEC.")).toBeVisible();
  await expect(dialog.getByLabel("Es proveedor")).toBeDisabled();
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(heading(page, "PERSONA DE PRUEBA 678")).toBeVisible();
});

test("warns about a closed RUC, and about one that SUNAT does not have", async ({ page }) => {
  const dialog = await openNew(page, "/suppliers");
  const number = dialog.getByLabel("Número", { exact: true });
  await number.fill(CLOSED);
  await expect(dialog.getByText("SUNAT lo reporta como BAJA DE OFICIO, NO HABIDO")).toBeVisible();
  await expect(dialog.getByLabel("Razón social")).toHaveValue("EMPRESA DE PRUEBA 300 S.A.C.");
  await number.fill(MISSING);
  await expect(dialog.getByText("SUNAT no tiene este RUC.")).toBeVisible();
  // Nothing of the previous one stays.
  await expect(dialog.getByLabel("Razón social")).toHaveValue("");
  await expect(dialog.getByLabel("Distrito")).toHaveValue("");
  await number.fill(`${MISSING.slice(0, 10)}${(Number(MISSING[10]) + 1) % 10}`);
  await expect(dialog.getByText("Revisa el RUC: algún dígito no es correcto.")).toBeVisible();
});

test("without the lookup, the data is typed by hand", async ({ page, tenant }) => {
  const dialog = await openNew(page, "/suppliers");
  await page.keyboard.type(DOWN);
  await expect(dialog.getByText("No pudimos consultar a SUNAT. Escribe los datos.")).toBeVisible();
  await dialog.getByLabel("Razón social").fill("Importadora Manual S.A.");
  await dialog.getByLabel("Dirección fiscal").fill("Jr. Prueba 1");
  await dialog.getByLabel("Distrito").pressSequentially("miraf lima");
  await page.getByRole("option", { name: "Miraflores, Lima, Lima", exact: true }).click();
  await dialog.getByLabel("Moneda en la que factura").selectOption("Dólares");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(heading(page, "Importadora Manual S.A.")).toBeVisible();
  expect(await read(tenant, idIn(page))).toMatchObject({
    ubigeo: "150122",
    supplierCurrency: "USD",
    taxStatus: null,
    isSupplier: true,
    isCustomer: false,
  });
});

test("the lookup never replaces what was typed, unless it is asked to", async ({ page }) => {
  const dialog = await openNew(page);
  await dialog.getByLabel("Razón social").fill("Como yo lo escribo");
  await dialog.getByLabel("Número", { exact: true }).fill(FOUND);
  await expect(dialog.getByText("SUNAT lo tiene como «EMPRESA DE PRUEBA 123 S.A.C.»")).toBeVisible();
  await expect(dialog.getByLabel("Razón social")).toHaveValue("Como yo lo escribo");
  await expect(dialog.getByLabel("Distrito")).toHaveValue("Lima, Lima, Lima");
  await dialog.getByRole("button", { name: "Usar los datos de SUNAT" }).click();
  await expect(dialog.getByLabel("Razón social")).toHaveValue("EMPRESA DE PRUEBA 123 S.A.C.");
});

test("a late answer about another number is ignored", async ({ page }) => {
  await page.route("**/api/v1/parties/lookup", async (route) => {
    if (route.request().postDataJSON().docNumber === CLOSED) await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue().catch(() => undefined);
  });
  const dialog = await openNew(page);
  const number = dialog.getByLabel("Número", { exact: true });
  await number.fill(CLOSED);
  await expect(dialog.getByText("Buscando en SUNAT…")).toBeVisible();
  await number.fill(FOUND);
  await expect(dialog.getByLabel("Razón social")).toHaveValue("EMPRESA DE PRUEBA 123 S.A.C.");
  await page.waitForTimeout(2000);
  await expect(dialog.getByLabel("Razón social")).toHaveValue("EMPRESA DE PRUEBA 123 S.A.C.");
  await expect(dialog.getByText("SUNAT lo reporta como")).toHaveCount(0);
});

test("one that is already registered is used, or gets the other role", async ({ page, tenant }) => {
  const id = await register(tenant, {
    docType: "ruc",
    docNumber: FOUND,
    name: "Ya Registrada S.A.C.",
    isSupplier: true,
  });
  let dialog = await openNew(page);
  await page.keyboard.type(FOUND);
  await expect(dialog.getByText("Ya está registrado como proveedor.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Guardar" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Agregarlo como cliente" }).click();
  await expect(page).toHaveURL(new RegExp(`/customers/${id}$`));
  expect(await read(tenant, id)).toMatchObject({ name: "Ya Registrada S.A.C.", isCustomer: true, isSupplier: true });
  dialog = await openNew(page);
  await page.keyboard.type(FOUND);
  await expect(dialog.getByText("Ya está en tus clientes.")).toBeVisible();
  await dialog.getByRole("button", { name: "Usar este cliente" }).click();
  await expect(page).toHaveURL(new RegExp(`/customers/${id}$`));
});

test("says what is wrong in each field, and saves nothing", async ({ page }) => {
  let sent = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/v1/parties")) sent++;
  });
  const dialog = await openNew(page);
  await dialog.getByLabel("Correo").fill("luz@");
  await dialog.getByLabel("Límite de crédito").fill("3,45");
  await dialog.getByLabel("Es cliente").uncheck();
  await dialog.getByRole("button", { name: "Guardar" }).click();
  for (const text of ["Este RUC no existe", "Escribe el nombre", "Revisa el correo", "Marca si es cliente"]) {
    await expect(dialog.getByRole("alert").filter({ hasText: text })).toBeVisible();
  }
  await expect(dialog.getByLabel("Número", { exact: true })).toBeFocused();
  await dialog.getByLabel("Es cliente").check();
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(alert(page, "Escribe el monto así: 5000.50")).toBeVisible();
  expect(sent).toBe(0);
});

test("marks a field until it is right, and leaves the cursor where it is", async ({ page }) => {
  const dialog = await openNew(page);
  await dialog.getByLabel("Correo").fill("luz@");
  await dialog.getByLabel("Límite de crédito").fill("3,45");
  // The name is still empty: Enter is also how many people search.
  await dialog.getByLabel("Número", { exact: true }).fill(DOWN);
  await expect(dialog.getByText("No pudimos consultar a SUNAT.")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(dialog.getByLabel("Razón social")).toBeFocused();
  await dialog.getByLabel("Correo").click();
  await page.keyboard.press("End");
  await page.keyboard.type("correo.pe");
  await expect(dialog.getByLabel("Correo")).toHaveValue("luz@correo.pe");
  await expect(dialog.getByLabel("Límite de crédito")).toHaveValue("3,45");
  await expect(dialog.getByRole("alert").filter({ hasText: "Revisa el correo" })).toHaveCount(0);
  await dialog.getByLabel("Número", { exact: true }).fill(FOUND);
  await expect(dialog.getByRole("alert").filter({ hasText: "Escribe el nombre" })).toHaveCount(0);
});

test("a district that was typed is never lost in silence", async ({ page, tenant }) => {
  const id = await register(tenant, {
    docType: "ruc",
    docNumber: FOUND,
    name: "Con Distrito S.A.C.",
    ubigeo: "040101",
    isCustomer: true,
  });
  await page.goto(`/customers/${id}`);
  await page.getByRole("button", { name: "Editar" }).click();
  const dialog = dialogOf(page);
  const district = dialog.getByLabel("Distrito");
  await district.click();
  await page.keyboard.type("mirafloers");
  await expect(page.getByText("Ningún distrito se llama así.")).toBeVisible();
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(dialog.getByText("Elige el distrito de la lista.")).toBeVisible();
  await expect(district).toHaveValue("mirafloers");
  // Escape goes back to the one it had, and the next one is for the dialog.
  await district.press("Escape");
  await expect(district).toHaveValue("Arequipa, Arequipa, Arequipa");
  await district.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Editar" }).click();
  await district.click();
  await page.keyboard.type("santiago de surco");
  // Only one is called like that.
  await expect(page.getByRole("option")).toHaveCount(1);
  // By its type: with the list open, the rest is hidden from screen readers and from roles.
  await page.locator("button[type=submit]").click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await read(tenant, id)).ubigeo).toBe("150140");
});

test("a new customer is not saved without the district that was typed", async ({ page }) => {
  const dialog = await openNew(page);
  await dialog.getByLabel("Número", { exact: true }).fill(DOWN);
  await dialog.getByLabel("Razón social").fill("Sin Distrito S.A.C.");
  const district = dialog.getByLabel("Distrito");
  await district.click();
  // Several are called like that.
  await page.keyboard.type("miraflores");
  await expect(page.getByRole("option").nth(1)).toBeVisible();
  await page.locator("button[type=submit]").click();
  await expect(dialog.getByText("Elige el distrito de la lista.")).toBeVisible();
  await expect(district).toHaveValue("miraflores");
  await district.fill("mirafloers");
  await expect(dialog.getByText("Elige el distrito de la lista.")).toHaveCount(0);
  await expect(page.getByText("Ningún distrito se llama así.")).toBeVisible();
  await district.press("Enter");
  await expect(alert(page, "Elige el distrito")).toBeVisible();
  // Clearing it by hand is a choice.
  await district.fill("");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(heading(page, "Sin Distrito S.A.C.")).toBeVisible();
});

test("says when the address in the form is not the one that SUNAT has", async ({ page }) => {
  const dialog = await openNew(page);
  await dialog.getByLabel("Dirección fiscal").fill("Jr. De Otra Empresa 5");
  await dialog.getByLabel("Número", { exact: true }).fill(FOUND);
  await expect(dialog.getByText("En SUNAT su dirección es AV. EJEMPLO 123, LIMA - LIMA - LIMA.")).toBeVisible();
  // Taking them also replaces a district that was being typed.
  await dialog.getByLabel("Distrito").fill("mirafloers");
  await dialog.getByLabel("Razón social").click();
  await dialog.getByRole("button", { name: "Usar los datos de SUNAT" }).click();
  await expect(dialog.getByLabel("Dirección fiscal")).toHaveValue("AV. EJEMPLO 123, LIMA - LIMA - LIMA");
  await expect(dialog.getByLabel("Distrito")).toHaveValue("Lima, Lima, Lima");
  await expect(dialog.getByText("Datos de SUNAT. Revísalos antes de guardar.")).toBeVisible();
});

test("the focus goes back to where it was", async ({ page }) => {
  const dialog = await openNew(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Nuevo cliente" })).toBeFocused();
  await page.keyboard.press("Enter");
  await dialog.getByLabel("Razón social").click();
  await page.keyboard.type("Ferre");
  await page.keyboard.press("Escape");
  await expect(dialog.getByRole("button", { name: "Seguir editando" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByLabel("Razón social")).toBeFocused();
});

test("a change whose answer was lost shows up after closing the form", async ({ page, tenant }) => {
  const id = await register(tenant, { docType: "ruc", docNumber: FOUND, name: "Se Guardó S.A.C.", isCustomer: true });
  await page.goto(`/customers/${id}`);
  await page.getByRole("button", { name: "Agregar dirección" }).click();
  await dialogOf(page).getByLabel("Dirección").fill("Av. Una Vez 1");
  await page.route("**/addresses", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await dialogOf(page).getByRole("button", { name: "Guardar" }).click();
  await expect(dialogOf(page).getByRole("alert")).toBeVisible();
  await dialogOf(page).getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByText("Av. Una Vez 1")).toBeVisible();
});

test("a page that cannot refresh keeps the form that is open", async ({ page, tenant }) => {
  const id = await register(tenant, { docType: "ruc", docNumber: FOUND, name: "Abierta S.A.C.", isCustomer: true });
  await page.clock.install();
  await page.goto(`/customers/${id}`);
  await page.getByRole("button", { name: "Editar" }).click();
  await dialogOf(page).getByLabel("Teléfono").fill("999");
  await page.route(`**/api/v1/parties/${id}`, (route) => route.fulfill({ status: 401, json: { error: "No" } }));
  const refreshed = page.waitForResponse(`**/api/v1/parties/${id}`);
  await comeBack(page);
  await refreshed;
  await expect(page.getByText("No se pudo cargar la información")).toBeVisible();
  await expect(dialogOf(page).getByLabel("Teléfono")).toHaveValue("999");
});

test("says that someone else deleted the customer", async ({ page, tenant }) => {
  const id = await register(tenant, { docType: "ruc", docNumber: FOUND, name: "Se Va S.A.C.", isCustomer: true });
  await page.goto(`/customers/${id}`);
  await page.getByRole("button", { name: "Editar" }).click();
  await dialogOf(page).getByLabel("Teléfono").fill("999");
  await tenant.write("DELETE", `/api/v1/parties/${id}`);
  await dialogOf(page).getByRole("button", { name: "Guardar" }).click();
  await expect(alert(page, "Está eliminado")).toBeVisible();
});

test("an answer that arrives after leaving the page does not open another one", async ({ page }) => {
  await page.goto("/suppliers");
  await page.getByRole("link", { name: "Clientes" }).click();
  await page.getByRole("button", { name: "Nuevo cliente" }).click();
  const dialog = dialogOf(page);
  await dialog.getByLabel("Número", { exact: true }).fill(FOUND);
  await expect(dialog.getByLabel("Razón social")).toHaveValue("EMPRESA DE PRUEBA 123 S.A.C.");
  let answered = false;
  await page.route("**/api/v1/parties", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
    answered = true;
  });
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await page.evaluate(() => history.back());
  await leaveUnsaved(page);
  await expect(heading(page, "Proveedores")).toBeVisible();
  await expect.poll(() => answered).toBe(true);
  await page.waitForTimeout(1000);
  await expect(page).toHaveURL(/\/suppliers$/);
});

test("keeps what was typed when saving fails, and saves it once on retry", async ({ page, tenant }) => {
  const dialog = await openNew(page);
  await page.keyboard.type(FOUND);
  await expect(dialog.getByLabel("Razón social")).toHaveValue("EMPRESA DE PRUEBA 123 S.A.C.");
  // It is saved, but the answer is lost.
  await page.route("**/api/v1/parties", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(alert(page, "No hay conexión con el servidor.")).toBeVisible();
  await expect(dialog.getByLabel("Razón social")).toHaveValue("EMPRESA DE PRUEBA 123 S.A.C.");
  await page.unroute("**/api/v1/parties");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(heading(page, "EMPRESA DE PRUEBA 123 S.A.C.")).toBeVisible();
  const { total } = await tenant.write<{ total: number }>("POST", "/api/v1/parties/search", {});
  expect(total).toBe(1);
});

test("asks before discarding what was typed", async ({ page }) => {
  const dialog = await openNew(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Nuevo cliente" }).click();
  await dialog.getByLabel("Razón social").fill("A medias");
  await page.keyboard.press("Escape");
  await expect(alert(page, "¿Descartas lo que escribiste?")).toBeInViewport();
  // Holding it down does not discard.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Seguir editando" }).click();
  await expect(dialog.getByLabel("Razón social")).toHaveValue("A medias");
  await page.mouse.click(5, 5);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await dialog.getByRole("button", { name: "Descartar" }).click();
  await expect(dialog).toHaveCount(0);
});

test("edits only what changed, over someone else's changes", async ({ page, tenant }) => {
  const id = await register(tenant, { docType: "ruc", docNumber: FOUND, name: "Antes S.A.C.", isCustomer: true });
  await page.goto(`/customers/${id}`);
  await page.getByRole("button", { name: "Editar" }).click();
  const dialog = dialogOf(page);
  // Its own document is not looked up again.
  await expect(dialog.getByText("Ya está")).toHaveCount(0);
  await dialog.getByLabel("Razón social").fill("Después S.A.C.");
  await tenant.write("PATCH", `/api/v1/parties/${id}`, { contactPhone: "111 222" });
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(heading(page, "Después S.A.C.")).toBeVisible();
  await expect(page.getByText("111 222")).toBeVisible();
  await expect(dialog).toHaveCount(0);
});

test("changes the document, and says when another one has it", async ({ page, tenant }) => {
  await register(tenant, { docType: "ruc", docNumber: CLOSED, name: "La Otra S.A.C.", isCustomer: true });
  const id = await register(tenant, {
    docType: "ruc",
    docNumber: FOUND,
    name: "Mal Escrita S.A.C.",
    isCustomer: true,
    paymentTermDays: 15,
    creditLimit: "100",
  });
  await page.goto(`/customers/${id}`);
  await page.getByRole("button", { name: "Editar" }).click();
  const dialog = dialogOf(page);
  const number = dialog.getByLabel("Número", { exact: true });
  await number.fill(CLOSED);
  await expect(dialog.getByText("Ya tiene este documento.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Guardar" })).toHaveCount(0);
  await number.fill(MISSING);
  await expect(dialog.getByText("Es otro documento: confirma su crédito.")).toBeVisible();
  await expect(dialog.getByText("SUNAT no tiene este RUC.")).toBeVisible();
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText(`RUC ${MISSING}`)).toBeVisible();
  // What the form showed is what stays.
  expect(await read(tenant, id)).toMatchObject({ docNumber: MISSING, paymentTermDays: 15, creditLimit: "100.00" });
});

test("another RUC keeps the status that SUNAT reports for it", async ({ page, tenant }) => {
  const id = await register(tenant, {
    docType: "ruc",
    docNumber: CLOSED,
    name: "Con Estado S.A.C.",
    isCustomer: true,
    taxStatus: "ACTIVO",
    taxCondition: "HABIDO",
    taxCheckedAt: "2026-12-01T15:00:00.000Z",
  });
  await page.goto(`/customers/${id}`);
  await page.getByRole("button", { name: "Editar" }).click();
  await dialogOf(page).getByLabel("Número", { exact: true }).fill(FOUND);
  await expect(dialogOf(page).getByText("SUNAT lo tiene como")).toBeVisible();
  await dialogOf(page).getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText(`RUC ${FOUND}`)).toBeVisible();
  expect(await read(tenant, id)).toMatchObject({ taxStatus: "ACTIVO", taxCondition: "HABIDO" });
});

test("sellers register customers, but do not set their credit", async ({ page, tenant }) => {
  await tenant.signIn("sales");
  const dialog = await openNew(page);
  await page.keyboard.type(FOUND);
  await expect(dialog.getByLabel("Razón social")).toHaveValue("EMPRESA DE PRUEBA 123 S.A.C.");
  await expect(dialog.getByLabel("Límite de crédito")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(heading(page, "EMPRESA DE PRUEBA 123 S.A.C.")).toBeVisible();
  await expect(page.getByText("Al contado")).toBeVisible();
});

test("sellers cannot change the document of a customer with credit", async ({ page, tenant }) => {
  const id = await register(tenant, {
    docType: "ruc",
    docNumber: FOUND,
    name: "Con Crédito S.A.C.",
    isCustomer: true,
    paymentTermDays: 30,
    creditLimit: "5000.00",
  });
  await tenant.signIn("sales");
  await page.goto(`/customers/${id}`);
  await page.getByRole("button", { name: "Editar" }).click();
  const dialog = dialogOf(page);
  await expect(dialog.getByLabel("Número", { exact: true })).toBeDisabled();
  await expect(dialog.getByText("solo el dueño o el contador")).toBeVisible();
  await dialog.getByLabel("Teléfono").fill("999 111 222");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByText("999 111 222")).toBeVisible();
  expect(await read(tenant, id)).toMatchObject({ paymentTermDays: 30, creditLimit: "5000.00" });
});

test("adds, edits and deletes delivery addresses", async ({ page, tenant }) => {
  const id = await register(tenant, { docType: "ruc", docNumber: FOUND, name: "Con Obras S.A.C.", isCustomer: true });
  await page.goto(`/customers/${id}`);
  const section = page.getByRole("region", { name: "Direcciones de entrega" });
  await section.getByRole("button", { name: "Agregar dirección" }).click();
  const dialog = dialogOf(page);
  await dialog.getByLabel("Nombre").fill("Obra Surco");
  await dialog.getByLabel("Dirección", { exact: true }).fill("Jr. Prueba 456");
  await dialog.getByLabel("Distrito").pressSequentially("santiago surco");
  // Tab takes the first one, as Enter does.
  await expect(page.getByRole("option").first()).toHaveText("Santiago de Surco, Lima, Lima");
  await page.keyboard.press("Tab");
  await expect(dialog.getByLabel("Distrito")).toHaveValue("Santiago de Surco, Lima, Lima");
  await dialog.getByLabel("Referencia").fill("Portón azul");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(section).toContainText("Jr. Prueba 456 · Santiago de Surco, Lima, Lima");
  await expect(section).toContainText("Portón azul");

  await section.getByRole("button", { name: "Editar Obra Surco" }).click();
  await expect(dialog.getByLabel("Distrito")).toHaveValue("Santiago de Surco, Lima, Lima");
  await dialog.getByLabel("Referencia").fill("");
  await dialog.getByLabel("Dirección", { exact: true }).fill("Jr. Prueba 789");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(section).toContainText("Jr. Prueba 789");
  await expect(section).not.toContainText("Portón azul");
  expect((await read(tenant, id)).addresses).toMatchObject([
    { label: "Obra Surco", address: "Jr. Prueba 789", ubigeo: "150140", reference: null },
  ]);

  await section.getByRole("button", { name: "Eliminar Obra Surco" }).click();
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await section.getByRole("button", { name: "Eliminar Obra Surco" }).click();
  await dialog.getByRole("button", { name: "Eliminar" }).click();
  await expect(section).toContainText("No tiene direcciones de entrega.");
});

test("an address is registered once although its answer is lost", async ({ page, tenant }) => {
  const id = await register(tenant, { docType: "ruc", docNumber: FOUND, name: "Con Obras S.A.C.", isCustomer: true });
  await page.goto(`/customers/${id}`);
  await page.getByRole("button", { name: "Agregar dirección" }).click();
  const dialog = dialogOf(page);
  await dialog.getByLabel("Dirección", { exact: true }).fill("Jr. Prueba 456");
  await page.route("**/addresses", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(alert(page, "No hay conexión con el servidor.")).toBeVisible();
  await page.unroute("**/addresses");
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await read(tenant, id)).addresses).toHaveLength(1);
});
