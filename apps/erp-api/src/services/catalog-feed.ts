import type { CatalogChangesRequest, CatalogChangesV1, CatalogProduct } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/erp-db";
import { toCents } from "@ticketya/shared";
import { and, asc, eq, sql } from "drizzle-orm";
import { paddedCode } from "./products";

const { brand, product, productFamily, unit } = schema;

/** `<transaction>:<product>`, of the last product sent. Anything else starts from the beginning. */
const CURSOR = /^(\d{1,20}):([0-9a-f-]{36})$/;

/**
 * Products that changed after the cursor, for the registers of TicketYa: never the cost. Deleted ones
 * and those without a price are sent as not for sale, because the register charges the price it has.
 *
 * `changed_xid` is written by the database (see the migration `catalog_changes`). A name that a product
 * points to counts as a change of the product.
 */
export async function listCatalogChanges(
  db: Database,
  { tenantId, cursor, limit }: CatalogChangesRequest,
): Promise<CatalogChangesV1> {
  const [, xid = "0", lastId = "00000000-0000-0000-0000-000000000000"] = cursor?.match(CURSOR) ?? [];
  const snapshot = sql`pg_current_snapshot()`;
  // In a restored backup, rows and cursors may come from transactions this server has not reached. Those
  // rows count as the oldest, and such a cursor as none.
  const changed = sql`greatest(${sql.join(
    [product, productFamily, brand, unit].map(
      (table) => sql`case when ${table}.changed_xid < pg_snapshot_xmax(${snapshot}) then ${table}.changed_xid end`,
    ),
    sql`, `,
  )}, '0'::xid8)`;
  const rows = await db
    .select({
      row: product,
      family: productFamily.name,
      brand: brand.name,
      unit: unit.name,
      changed: sql<string>`${changed}::text`,
      // Another transaction, still open, could commit a change older than this one.
      settled: sql<boolean>`${changed} < pg_snapshot_xmin(${snapshot})`,
      updatedAt: sql<string>`greatest(${product.updatedAt}, ${productFamily.updatedAt}, ${brand.updatedAt}, ${unit.updatedAt})`,
    })
    .from(product)
    .innerJoin(unit, and(eq(unit.tenantId, product.tenantId), eq(unit.id, product.unitId)))
    .leftJoin(productFamily, and(eq(productFamily.tenantId, product.tenantId), eq(productFamily.id, product.familyId)))
    .leftJoin(brand, and(eq(brand.tenantId, product.tenantId), eq(brand.id, product.brandId)))
    .where(
      and(
        eq(product.tenantId, tenantId),
        sql`((${changed}, ${product.id}) > (${xid}::xid8, ${lastId}::uuid)
          or ${xid}::xid8 >= pg_snapshot_xmax(${snapshot}))`,
      ),
    )
    .orderBy(asc(changed), asc(product.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const lastSettled = page.findLast((row) => row.settled);
  const cursorOf = (row: (typeof rows)[number] | undefined) => (row ? `${row.changed}:${row.row.id}` : (cursor ?? "0"));
  return {
    products: page.map(({ row, updatedAt, ...names }): CatalogProduct => {
      const code = paddedCode(row.code);
      return {
        id: row.id,
        sku: row.sku ?? code,
        barcode: row.barcode,
        alias: row.previousCode ?? (row.sku ? code : null),
        name: row.name,
        description: null,
        brand: names.brand,
        category: names.family,
        unit: names.unit,
        salePrice: row.listPrice === null ? 0 : toCents(Number(row.listPrice)),
        salePriceUsd: null,
        active: row.active && row.deletedAt === null && row.listPrice !== null,
        stock: [],
        updatedAt: new Date(updatedAt).toISOString(),
      };
    }),
    cursor: cursorOf(last),
    hasMore: rows.length > limit,
    ...(last && !last.settled && { resumeFrom: cursorOf(lastSettled) }),
  };
}
