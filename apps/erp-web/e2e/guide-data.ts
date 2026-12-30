import type { Page } from "@playwright/test";
import { toLimaDateString } from "@ticketya/shared";
import { expect, type Tenant } from "./helpers";
import { openShop } from "./stock-data";

export const dialogOf = (page: Page) => page.getByRole("dialog");
export const answer = (page: Page, name: string) => page.getByText(name, { exact: true }).click();
export const review = (page: Page) => page.getByRole("button", { name: "Revisar y emitir" }).click();
export const issue = (page: Page) => dialogOf(page).getByRole("button", { name: "Emitir guía" }).click();
export const issued = (page: Page) => page.getByRole("region", { name: "Guía emitida" });
export const tomorrow = () => toLimaDateString(new Date(Date.now() + 86_400_000));

interface Guide {
  id: string;
  series: string;
  number: number;
}
export const guidesOf = async (tenant: Tenant) =>
  (await tenant.read<{ guides: Guide[] }>("/api/v1/despatch-guides")).guides.map(({ id }) => id);
export const readGuide = async (tenant: Tenant, id = "") =>
  (await tenant.read<{ guide: Record<string, unknown> }>(`/api/v1/despatch-guides/${id}`)).guide;

/** Two branches with an address, 100 nails in Centro, a customer and who drives. */
export async function ready(tenant: Tenant) {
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

export async function chooseCustomer(page: Page, label = "Buscar cliente") {
  await page.getByRole("combobox", { name: label }).pressSequentially("constructora");
  await page.getByRole("option", { name: /Constructora Prueba/ }).click();
  await expect(page.getByRole("button", { name: "Cambiar" })).toBeVisible();
}
export async function addNails(page: Page, quantity: string) {
  await page.getByRole("combobox", { name: "Agregar producto" }).pressSequentially("clavo");
  await page.getByRole("option", { name: /Clavo de acero/ }).click();
  await page.getByLabel("Cantidad de Clavo de acero").fill(quantity);
}
export async function chooseTruck(page: Page) {
  await page.getByLabel("Chofer", { exact: true }).selectOption({ label: "Luis Prueba · 12345678" });
  await page.getByLabel("Vehículo", { exact: true }).selectOption({ label: "ABC123 · Camión blanco" });
  await page.getByLabel("Peso total en kilos").fill("12.5");
}
