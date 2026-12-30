import type { PurchaseResponse } from "@ticketya/erp-api/schemas/purchases";
import { toLimaDateString } from "@ticketya/shared";
import type { Tenant } from "./helpers";
import { openShop } from "./stock-data";

export const dayAgo = (days: number) => toLimaDateString(new Date(Date.now() - days * 86_400_000));
export const display = (date: string) => date.split("-").reverse().join("/");

/** A shop with two branches, two suppliers and a product, that buys through the API. */
export async function openBuyer(tenant: Tenant) {
  const shop = await openShop(tenant);
  const addSupplier = async (docNumber: string, name: string) =>
    (
      await tenant.write<{ party: { id: string } }>("POST", "/api/v1/parties", {
        docType: "ruc",
        docNumber,
        name,
        isSupplier: true,
      })
    ).party.id;
  const importer = await addSupplier("20999999027", "Importadora Prueba S.A.");
  const factory = await addSupplier("20999999035", "Fábrica de Clavos E.I.R.L.");
  const nail = await shop.add("Clavo de acero 2 pulgadas");
  let number = 0;
  /** 10 nails at S/ 2.00 from the importer, registered in Centro today. */
  const buy = async (change: object = {}) => {
    const { purchase } = await tenant.write<PurchaseResponse>("POST", "/api/v1/purchases", {
      draft: false,
      warehouseId: shop.center.warehouseId,
      supplierId: importer,
      series: "F001",
      number: String(++number),
      issueDate: dayAgo(0),
      lines: [{ productId: nail, quantity: "10", unitCost: "2" }],
      ...change,
    });
    return purchase;
  };
  return { ...shop, importer, factory, nail, buy };
}
