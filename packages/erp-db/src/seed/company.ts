import type { Database } from "../index";
import { company } from "../schema";

/** Invented businesses. Two tenants, so a tenant leak is visible while developing. */
export async function seedCompany(db: Database) {
  await db
    .insert(company)
    .values([
      {
        id: "01900000-0000-7000-8000-000000000001",
        tenantId: "demo-ferreteria",
        ruc: "20999999991",
        legalName: "Ferretería Demo S.A.C.",
      },
      {
        id: "01900000-0000-7000-8000-000000000002",
        tenantId: "demo-libreria",
        ruc: "20999999992",
        legalName: "Librería Demo E.I.R.L.",
      },
    ])
    .onConflictDoNothing();
}
