import { eq } from "drizzle-orm";
import type { Database } from "../index";
import { branch, documentSeries, igvRate, warehouse } from "../schema";

const id = (suffix: string) => `01900000-0000-7000-8000-0000000001${suffix}`;

/** One business with two branches and one with a single branch. */
const TENANTS = [
  {
    tenantId: "demo-ferreteria",
    rateId: id("21"),
    branches: [
      { id: id("01"), warehouseId: id("11"), name: "Sucursal principal", establishmentCode: "0000" },
      { id: id("02"), warehouseId: id("12"), name: "Sucursal Norte", establishmentCode: "0001" },
    ],
  },
  {
    tenantId: "demo-libreria",
    rateId: id("22"),
    branches: [{ id: id("03"), warehouseId: id("13"), name: "Sucursal principal", establishmentCode: "0000" }],
  },
];

/** Leaves alone a business that already has branches: they may have been added by hand. */
export async function seedBranches(db: Database) {
  await db.transaction(async (tx) => {
    for (const { tenantId, rateId, branches } of TENANTS) {
      if (await tx.$count(branch, eq(branch.tenantId, tenantId))) continue;
      for (const [index, { warehouseId, ...row }] of branches.entries()) {
        await tx.insert(branch).values({ ...row, tenantId });
        await tx
          .insert(warehouse)
          .values({ id: warehouseId, tenantId, branchId: row.id, name: "Almacén principal", isDefault: true });
        const n = index + 1;
        await tx.insert(documentSeries).values([
          { tenantId, branchId: row.id, type: "factura", series: `F00${n}` },
          { tenantId, branchId: row.id, type: "boleta", series: `B00${n}` },
          { tenantId, branchId: row.id, type: "factura_credit_note", series: `FC0${n}` },
          { tenantId, branchId: row.id, type: "boleta_credit_note", series: `BC0${n}` },
          { tenantId, branchId: row.id, type: "despatch_guide", series: `T00${n}` },
        ]);
      }
      await tx
        .insert(igvRate)
        .values({ id: rateId, tenantId, validFrom: "2011-03-01", percentage: "18" })
        .onConflictDoNothing();
    }
  });
}
