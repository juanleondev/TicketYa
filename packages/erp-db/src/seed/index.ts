import type { Database } from "../index";
import { seedCompany } from "./company";
import { seedParty } from "./party";

/** One function per area, parents first. Each one can run again without duplicating rows. */
export async function seed(db: Database) {
  await seedCompany(db);
  await seedParty(db);
}
