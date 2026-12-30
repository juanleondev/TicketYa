import { eq } from "drizzle-orm";
import type { Database } from "../index";
import { brand, productFamily, productGroup, unit } from "../schema";

const tenantId = "demo-ferreteria";
const id = (suffix: string) => `01900000-0000-7000-8000-0000000002${suffix}`;

export const SEED_CATALOGS = {
  tools: id("01"),
  pipes: id("02"),
  drills: id("11"),
  pvc: id("12"),
  brand: id("21"),
  unit: id("31"),
  meter: id("32"),
};

/** Leaves alone a business that already has families: they may have been added by hand. */
export async function seedProductCatalogs(db: Database) {
  await db.transaction(async (tx) => {
    if (await tx.$count(productFamily, eq(productFamily.tenantId, tenantId))) return;
    const ids = SEED_CATALOGS;
    await tx
      .insert(productFamily)
      .values([
        { id: ids.tools, tenantId, name: "Herramientas" },
        { id: ids.pipes, tenantId, name: "Tuberías" },
      ])
      .onConflictDoNothing();
    await tx
      .insert(productGroup)
      .values([
        { id: ids.drills, tenantId, familyId: ids.tools, name: "Taladros" },
        { id: ids.pvc, tenantId, familyId: ids.pipes, name: "PVC" },
      ])
      .onConflictDoNothing();
    await tx.insert(brand).values({ id: ids.brand, tenantId, name: "Marca Demo" }).onConflictDoNothing();
    await tx
      .insert(unit)
      .values([
        { id: ids.unit, tenantId, name: "Unidad", sunatCode: "NIU" },
        { id: ids.meter, tenantId, name: "Metro", sunatCode: "MTR" },
      ])
      .onConflictDoNothing();
  });
}
