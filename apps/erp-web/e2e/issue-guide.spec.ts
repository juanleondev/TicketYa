import type { Page } from "@playwright/test";
import { toLimaDateString } from "@ticketya/shared";
import { expect, leaveUnsaved, type Tenant, test } from "./helpers";
import { openShop } from "./stock-data";

const NEW = "/despatch-guides/new";
const dialogOf = (page: Page) => page.getByRole("dialog");
const answer = (page: Page, name: string) => page.getByText(name, { exact: true }).click();
const review = (page: Page) => page.getByRole("button", { name: "Revisar y emitir" }).click();
const issue = (page: Page) => dialogOf(page).getByRole("button", { name: "Emitir guía" }).click();
const issued = (page: Page) => page.getByRole("region", { name: "Guía emitida" });
const tomorrow = () => toLimaDateString(new Date(Date.now() + 86_400_000));

interface Guide {
  id: string;
  series: string;
  number: number;
}
const guidesOf = async (tenant: Tenant) =>
  (await tenant.read<{ guides: Guide[] }>("/api/v1/despatch-guides")).guides.map(({ id }) => id);
const readGuide = async (tenant: Tenant, id = "") =>
  (await tenant.read<{ guide: Record<string, unknown> }>(`/api/v1/despatch-guides/${id}`)).guide;

/** Two branches with an address, 100 nails in Centro, a customer and who drives. */
async function ready(tenant: Tenant) {
  const shop = await openShop(tenant);
  await tenant.write("PATCH", "/api/v1/company", { address: "Av. Fiscal 100", ubigeo: "150101" });
  await tenant.write("PATCH", `/api/v1/branches/${shop.north.id}`, { address: "Jr. Norte 200", ubigeo: "150122" });
  const nail = await shop.add("Clavo de acero", { sku: "CLA-1" });
  await shop.move(nail, shop.center.warehouseId, "purchase", "100");
  const { party } = await tenant.write<{ party: { id: string } }>("POST", "/api/v1/parties", {
    docType: "ruc",
    docNumber: "20999999027",
    name: "Constructora Prueba S.A.C.",
    address: "Av. Uno 1",
    ubigeo: "150122",
    isCustomer: true,
  });
  await tenant.write("POST", "/api/v1/drivers", {
    idType: "dni",
    idNumber: "12345678",
    firstNames: "Luis",
    lastNames: "Prueba",
    licence: "Q12345678",
  });
  await tenant.write("POST", "/api/v1/vehicles", { plate: "ABC123", description: "Camión blanco" });
  const quantityOf = async () => (await tenant.read<{ quantity: string }>(`/api/v1/stock/${nail}`)).quantity;
  return { ...shop, nail, customer: party.id, quantityOf };
}

async function chooseCustomer(page: Page, label = "Buscar cliente") {
  await page.getByRole("combobox", { name: label }).pressSequentially("constructora");
  await page.getByRole("option", { name: /Constructora Prueba/ }).click();
  await expect(page.getByRole("button", { name: "Cambiar" })).toBeVisible();
}
async function addNails(page: Page, quantity: string) {
  await page.getByRole("combobox", { name: "Agregar producto" }).pressSequentially("clavo");
  await page.getByRole("option", { name: /Clavo de acero/ }).click();
  await page.getByLabel("Cantidad de Clavo de acero").fill(quantity);
}
async function chooseTruck(page: Page) {
  await page.getByLabel("Chofer", { exact: true }).selectOption({ label: "Luis Prueba · 12345678" });
  await page.getByLabel("Vehículo", { exact: true }).selectOption({ label: "ABC123 · Camión blanco" });
  await page.getByLabel("Peso total en kilos").fill("12.5");
}

test("sends goods out for another reason in a vehicle of the company, and they leave the stock", async ({
  page,
  tenant,
}) => {
  const { center, quantityOf } = await ready(tenant);
  await tenant.signInAt([center.id], "warehouse");
  await page.goto("/despatch-guides");
  await page.getByRole("link", { name: "Emitir guía" }).click();
  await expect(page.getByText("Centro · Av. Fiscal 100", { exact: false })).toBeVisible();

  // What is missing is marked, and the first of it gets the focus.
  await answer(page, "Otro motivo");
  await page.getByRole("textbox", { name: "Motivo" }).fill("Para una obra");
  await review(page);
  await expect(page.getByText("Elige una de las dos.")).toBeVisible();
  await expect(page.getByRole("radio", { name: "Sí, ahora" })).toBeFocused();
  for (const text of ["Elige a quién le llega.", "Agrega al menos un producto.", "Elige al chofer."]) {
    await expect(page.getByText(text)).toBeVisible();
  }
  await expect(dialogOf(page)).toHaveCount(0);

  await answer(page, "Sí, ahora");
  await chooseCustomer(page, "Buscar cliente o proveedor");
  // Its only address is already there.
  await expect(page.getByLabel("Llega a")).toHaveValue("Av. Uno 1");
  await expect(page.getByLabel("Distrito")).toHaveValue(/Miraflores/);
  await addNails(page, "120");
  await expect(page.getByText("No alcanza: quedaría en -20.")).toBeVisible();
  await page.getByRole("button", { name: "Línea libre" }).click();
  await expect(page.getByLabel("Descripción")).toBeFocused();
  await page.getByLabel("Descripción").fill("Tubos cortados");
  await page.getByLabel("Cantidad", { exact: true }).fill("3");
  await chooseTruck(page);
  await page.getByLabel("Bultos").fill("4");
  await page.getByLabel("Nota (opcional)").fill("Frágil");
  await review(page);
  await expect(dialogOf(page)).toContainText("Luis Prueba, placa ABC123");
  await expect(dialogOf(page)).toContainText("12.5 kg, 4 bultos");
  await expect(dialogOf(page)).toContainText("Sale con esta guía");
  await issue(page);

  await expect(issued(page)).toContainText("Guía T001-1 emitida");
  await expect(issued(page)).toContainText("Clavo de acero: el stock quedó en -20.");
  await expect(issued(page)).toContainText("Falta que SUNAT la acepte.");
  expect(await quantityOf()).toBe("-20.0000");
  const [id] = await guidesOf(tenant);
  expect(await readGuide(tenant, id)).toMatchObject({
    branchId: center.id,
    reason: { kind: "other", description: "Para una obra" },
    transport: { kind: "private", plate: "ABC123", driver: { idNumber: "12345678", licence: "Q12345678" } },
    packages: 4,
    note: "Frágil",
    movesStock: true,
    destination: { address: "Av. Uno 1", ubigeo: "150122" },
    lines: [
      { description: "Clavo de acero", quantity: "120.0000" },
      { description: "Tubos cortados", unitSunatCode: "NIU", quantity: "3.0000", productId: null },
    ],
  });

  await expect(issued(page).getByRole("link", { name: "Ver la guía" })).toHaveAttribute(
    "href",
    `/despatch-guides/${id}`,
  );
  await page.getByRole("button", { name: "Emitir otra" }).click();
  await expect(page.getByRole("combobox", { name: "Buscar cliente" })).toBeVisible();
  await expect(page.getByLabel("Peso total en kilos")).toHaveValue("");
});

test("a sale of the register, with a carrier registered on the way and another address, moves no stock", async ({
  page,
  tenant,
}) => {
  const { customer, quantityOf } = await ready(tenant);
  await tenant.write("POST", `/api/v1/parties/${customer}/addresses`, {
    label: "Obra Sur",
    address: "Jr. Dos 2",
    ubigeo: "150101",
  });
  await tenant.signIn("sales");
  await page.goto(NEW);
  await expect(page.getByText("ya salieron del stock con esa venta")).toBeVisible();
  await chooseCustomer(page);
  // Between two addresses, nobody guesses.
  await expect(page.getByLabel("Direcciones del destinatario")).toBeVisible();
  await expect(page.getByLabel("Llega a")).toHaveValue("");
  await page.getByLabel("Direcciones del destinatario").selectOption({ index: 2 });
  await expect(page.getByLabel("Llega a")).toHaveValue("Jr. Dos 2");
  await addNails(page, "5");

  await answer(page, "Un transportista");
  await page.getByRole("button", { name: "Agregar transportista" }).click();
  await page.getByLabel("RUC").fill("20999999001");
  await page.getByLabel("Razón social").fill("Transportes Prueba S.A.");
  await dialogOf(page).getByRole("button", { name: "Agregar transportista" }).click();
  await expect(dialogOf(page)).toHaveCount(0);
  // The new one is chosen.
  await expect(page.getByLabel("Transportista", { exact: true }).locator("option:checked")).toContainText(
    "Transportes Prueba S.A.",
  );
  await page.getByLabel("Fecha de entrega al transportista").fill(tomorrow().split("-").reverse().join("/"));
  await page.getByLabel("Peso total en kilos").fill("1,200");
  await page.getByLabel("Bultos").fill("1");
  await review(page);
  await expect(dialogOf(page)).toContainText("No cambia: ya salió");
  await issue(page);
  await expect(issued(page)).toContainText("Guía T001-1 emitida");
  expect(await quantityOf()).toBe("100.0000");
  const [id] = await guidesOf(tenant);
  expect(await readGuide(tenant, id)).toMatchObject({
    reason: { kind: "sale" },
    transport: { kind: "public", carrier: { ruc: "20999999001" } },
    transportDate: tomorrow(),
    grossWeight: { value: "1200.000" },
    movesStock: false,
    destination: { address: "Jr. Dos 2", ubigeo: "150101" },
  });
});

test("after a lost answer, trying again shows the same guide instead of a second one", async ({ page, tenant }) => {
  const { quantityOf } = await ready(tenant);
  await page.goto(NEW);
  await answer(page, "Otro motivo");
  await page.getByRole("textbox", { name: "Motivo" }).fill("Para reparar");
  await answer(page, "Sí, ahora");
  await chooseCustomer(page, "Buscar cliente o proveedor");
  await addNails(page, "10");
  await answer(page, "Tu auto o moto");
  await expect(page.getByLabel("Chofer", { exact: true })).toHaveCount(0);
  await page.getByLabel("Peso total en kilos").fill("8");
  await page.getByLabel("Bultos").fill("1");
  await page.route(
    "**/api/v1/despatch-guides",
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await review(page);
  await issue(page);
  await expect(dialogOf(page).getByRole("alert")).toContainText("No hay conexión con el servidor.");

  await expect(page.getByText("Puede que la guía sí se haya emitido.")).toHaveCount(1);
  // With something else, it says that the first one exists.
  await dialogOf(page).getByRole("button", { name: "Cancelar" }).click();
  await page.getByLabel("Bultos").fill("2");
  await review(page);
  await issue(page);
  await expect(dialogOf(page).getByRole("alert")).toContainText("Esta guía ya se emitió");
  await dialogOf(page).getByRole("button", { name: "Cancelar" }).click();
  await page.getByLabel("Bultos").fill("1");
  await review(page);
  await issue(page);
  await expect(issued(page)).toContainText("Guía T001-1 emitida");
  expect(await guidesOf(tenant)).toHaveLength(1);
  expect(await quantityOf()).toBe("90.0000");
});

test("what the API refuses is said, and leaving asks before losing it", async ({ page, tenant }) => {
  const { customer } = await ready(tenant);
  await page.goto(NEW);
  // An address typed before choosing whom is not replaced by the one they have.
  await page.getByLabel("Llega a").fill("Jr. Tres 3");
  await page.getByLabel("Distrito").fill("miraflores lima");
  await page.getByRole("option", { name: "Miraflores, Lima, Lima", exact: true }).click();
  await chooseCustomer(page);
  await expect(page.getByLabel("Llega a")).toHaveValue("Jr. Tres 3");
  await addNails(page, "10");
  // A reading that cannot be added to what is typed is said.
  await page.getByLabel("Cantidad de Clavo de acero").fill("12,5");
  await page.getByRole("combobox", { name: "Agregar producto" }).focus();
  await page.keyboard.type("CLA-1");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Sin agregar: CLA-1")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Entendido" }).click();
  await page.getByLabel("Cantidad de Clavo de acero").fill("10");
  await chooseTruck(page);
  await page.getByLabel("Bultos").fill("1");
  // A district half typed is not the one that was there.
  await page.getByLabel("Distrito").fill("zzz");
  await page.keyboard.press("Tab");
  await review(page);
  await expect(page.getByText("Elige el distrito de la lista.")).toBeVisible();
  await expect(dialogOf(page)).toHaveCount(0);
  await page.getByLabel("Distrito").fill("miraflores lima");
  await page.getByRole("option", { name: "Miraflores, Lima, Lima", exact: true }).click();
  await tenant.write("DELETE", `/api/v1/parties/${customer}`);
  await review(page);
  await issue(page);
  await expect(dialogOf(page).getByRole("alert")).toBeVisible();
  await dialogOf(page).getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("link", { name: "Guías" }).first().click();
  await leaveUnsaved(page);
  await expect(page).toHaveURL(/\/despatch-guides$/);
  expect(await guidesOf(tenant)).toHaveLength(0);
});

test("only who may, where they may, and from a branch with an address", async ({ page, tenant }) => {
  const { center } = await openShop(tenant);
  await page.goto(NEW);
  await expect(page.getByText("Falta la dirección o el ubigeo de esta sucursal.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Revisar y emitir" })).toBeDisabled();
  await tenant.write("PATCH", "/api/v1/company", { address: "Av. Fiscal 100" });
  await page.reload();
  await expect(page.getByText("Falta el ubigeo de tu empresa.")).toBeVisible();
  await tenant.write("PATCH", "/api/v1/company", { ubigeo: "150101" });
  await tenant.signIn("accountant");
  await page.reload();
  await expect(page.getByText("Tu rol no emite guías")).toBeVisible();
  // Taking goods out without a sale is of the warehouse.
  await tenant.signInAt([center.id], "sales");
  await page.reload();
  await answer(page, "Otro motivo");
  await answer(page, "Sí, ahora");
  await review(page);
  await expect(page.getByText("Solo el almacén puede sacar productos sin una venta.")).toBeVisible();
  await answer(page, "No, ya salieron");
  await expect(page.getByText("Solo el almacén puede sacar productos sin una venta.")).toHaveCount(0);
});
