import type { Database } from "../index";
import { party } from "../schema";

const tenantId = "demo-ferreteria";

/** Invented people and companies: a customer, a supplier and one that is both. */
export async function seedParty(db: Database) {
  await db
    .insert(party)
    .values([
      {
        id: "01900000-0000-7000-8000-000000000101",
        tenantId,
        docType: "ruc",
        docNumber: "20999999019",
        name: "Constructora Ejemplo S.A.C.",
        address: "Av. Ejemplo 123, Lima",
        ubigeo: "150101",
        isCustomer: true,
        paymentTermDays: 30,
        creditLimit: "5000.00",
        isSupplier: false,
        searchText: "20999999019 constructora ejemplo sac",
      },
      {
        id: "01900000-0000-7000-8000-000000000102",
        tenantId,
        docType: "ruc",
        docNumber: "20999999027",
        name: "Importadora Ejemplo S.A.",
        isCustomer: false,
        isSupplier: true,
        supplierCurrency: "USD",
        searchText: "20999999027 importadora ejemplo sa",
      },
      {
        id: "01900000-0000-7000-8000-000000000103",
        tenantId,
        docType: "ruc",
        docNumber: "20999999035",
        name: "Pinturas Ejemplo E.I.R.L.",
        isCustomer: true,
        isSupplier: true,
        searchText: "20999999035 pinturas ejemplo eirl",
      },
    ])
    .onConflictDoNothing();
}
