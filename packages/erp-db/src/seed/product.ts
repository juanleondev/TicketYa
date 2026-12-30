import { eq, inArray } from "drizzle-orm";
import type { Database } from "../index";
import { product, productFamily, unit as unitTable } from "../schema";
import { SEED_CATALOGS } from "./product-catalogs";

const tenantId = "demo-ferreteria";

/** Needs the demo lists: a business with its own is left alone. */
export async function seedProducts(db: Database) {
  const { tools, drills, pipes, pvc, brand, unit, meter } = SEED_CATALOGS;
  // A company made in the app has its own units, with other ids.
  const found = await Promise.all([
    db.$count(productFamily, eq(productFamily.id, tools)),
    db.$count(unitTable, inArray(unitTable.id, [unit, meter])),
  ]);
  if (found[0] < 1 || found[1] < 2) return;
  await db
    .insert(product)
    .values([
      {
        id: "01900000-0000-7000-8000-000000000301",
        tenantId,
        code: 1,
        sku: "TAL-650",
        name: "Taladro percutor 650 W",
        familyId: tools,
        groupId: drills,
        brandId: brand,
        unitId: unit,
        listPrice: "249.90",
        minPrice: "220.00",
        searchText: "000001 tal 650 tal650 taladro percutor 650 w",
      },
      {
        id: "01900000-0000-7000-8000-000000000302",
        tenantId,
        code: 2,
        sku: "TUB-12",
        name: 'Tubo PVC 1/2"',
        familyId: pipes,
        groupId: pvc,
        unitId: meter,
        listPrice: "4.50",
        searchText: "000002 tub 12 tub12 tubo pvc media_pulgada tubo pvc 1 2",
      },
    ])
    .onConflictDoNothing();
}
