import type { Database } from "../index";
import { seedBranches } from "./branch";
import { seedCompany } from "./company";
import { seedParty } from "./party";
import { seedProducts } from "./product";
import { seedProductCatalogs } from "./product-catalogs";

/** One function per area, parents first. Each one can run again without duplicating rows. */
export async function seed(db: Database) {
  await seedCompany(db);
  await seedBranches(db);
  await seedParty(db);
  await seedProductCatalogs(db);
  await seedProducts(db);
}
