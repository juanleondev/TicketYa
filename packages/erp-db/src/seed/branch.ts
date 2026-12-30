import type { Database } from "../index";
import { branch, igvRate, warehouse } from "../schema";

/** One business with two branches and one with a single branch. */
export async function seedBranches(db: Database) {
  const id = (suffix: string) => `01900000-0000-7000-8000-0000000001${suffix}`;
  const ferreteria = { tenantId: "demo-ferreteria" };
  const libreria = { tenantId: "demo-libreria" };
  await db
    .insert(branch)
    .values([
      { ...ferreteria, id: id("01"), name: "Sucursal principal", establishmentCode: "0000" },
      { ...ferreteria, id: id("02"), name: "Sucursal Norte", establishmentCode: "0001" },
      { ...libreria, id: id("03"), name: "Sucursal principal", establishmentCode: "0000" },
    ])
    .onConflictDoNothing();
  await db
    .insert(warehouse)
    .values([
      { ...ferreteria, id: id("11"), branchId: id("01"), name: "Almacén principal", isDefault: true },
      { ...ferreteria, id: id("12"), branchId: id("02"), name: "Almacén principal", isDefault: true },
      { ...libreria, id: id("13"), branchId: id("03"), name: "Almacén principal", isDefault: true },
    ])
    .onConflictDoNothing();
  await db
    .insert(igvRate)
    .values([
      { ...ferreteria, id: id("21"), validFrom: "2011-03-01", percentage: "18" },
      { ...libreria, id: id("22"), validFrom: "2011-03-01", percentage: "18" },
    ])
    .onConflictDoNothing();
}
