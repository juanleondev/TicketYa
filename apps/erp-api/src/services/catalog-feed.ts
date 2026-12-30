import type {
  BranchStock,
  CatalogChangesRequest,
  CatalogChangesV1,
  CatalogLookupRequest,
  CatalogLookupV1,
  CatalogProduct,
} from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/erp-db";
import { toCents } from "@ticketya/shared";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { isServiceUnit } from "../schemas/product-catalogs";
import { paddedCode } from "./products";

const { branch, brand, product, productFamily, stockBalance, unit, warehouse } = schema;

const fields = {
  row: product,
  family: productFamily.name,
  brand: brand.name,
  unit: unit.name,
  updatedAt: sql<string>`greatest(${product.updatedAt}, ${productFamily.updatedAt}, ${brand.updatedAt}, ${unit.updatedAt})`,
};
const ofUnit = and(eq(unit.tenantId, product.tenantId), eq(unit.id, product.unitId));
const ofFamily = and(eq(productFamily.tenantId, product.tenantId), eq(productFamily.id, product.familyId));
const ofBrand = and(eq(brand.tenantId, product.tenantId), eq(brand.id, product.brandId));

interface ProductRow {
  row: typeof product.$inferSelect;
  family: string | null;
  brand: string | null;
  unit: string;
  updatedAt: string;
}

/**
 * What a register may know: never the cost. A deleted product, or one without a price, is sent as not
 * for sale, because the register charges the price it has.
 */
function toCatalogProduct({ row, updatedAt, ...names }: ProductRow, stock: BranchStock[]): CatalogProduct {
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
    stock,
    updatedAt: new Date(updatedAt).toISOString(),
  };
}

/** `<transaction>:<product>`, of the last product sent. Anything else starts from the beginning. */
const CURSOR = /^(\d{1,20}):([0-9a-f-]{36})$/;

/**
 * Products that changed after the cursor, for the registers of TicketYa.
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
      ...fields,
      changed: sql<string>`${changed}::text`,
      // Another transaction, still open, could commit a change older than this one.
      settled: sql<boolean>`${changed} < pg_snapshot_xmin(${snapshot})`,
    })
    .from(product)
    .innerJoin(unit, ofUnit)
    .leftJoin(productFamily, ofFamily)
    .leftJoin(brand, ofBrand)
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
    products: page.map((row) => toCatalogProduct(row, [])),
    cursor: cursorOf(last),
    hasMore: rows.length > limit,
    ...(last && !last.settled && { resumeFrom: cursorOf(lastSettled) }),
  };
}

/** The products a seller opened, with what each active branch has now, added over its warehouses. */
export async function lookupCatalog(
  db: Database,
  { tenantId, productIds }: CatalogLookupRequest,
): Promise<CatalogLookupV1> {
  const [rows, balances] = await Promise.all([
    db
      .select({ ...fields, unitCode: unit.sunatCode })
      .from(product)
      .innerJoin(unit, ofUnit)
      .leftJoin(productFamily, ofFamily)
      .leftJoin(brand, ofBrand)
      .where(and(eq(product.tenantId, tenantId), inArray(product.id, productIds))),
    // A branch without any balance also has a row, with no product.
    db
      .select({
        branchId: branch.id,
        branchName: branch.name,
        storeId: branch.storeId,
        productId: stockBalance.productId,
        // Nothing leaves a closed warehouse.
        quantity: sql<string>`coalesce(sum(${stockBalance.quantity}) filter (where ${warehouse.active}), 0)`,
      })
      .from(branch)
      .leftJoin(warehouse, and(eq(warehouse.tenantId, branch.tenantId), eq(warehouse.branchId, branch.id)))
      .leftJoin(
        stockBalance,
        and(
          eq(stockBalance.tenantId, warehouse.tenantId),
          eq(stockBalance.warehouseId, warehouse.id),
          inArray(stockBalance.productId, productIds),
        ),
      )
      .where(and(eq(branch.tenantId, tenantId), eq(branch.active, true), isNull(branch.deletedAt)))
      .groupBy(branch.id, stockBalance.productId)
      .orderBy(asc(branch.establishmentCode)),
  ]);
  const branches = new Map(balances.map((balance) => [balance.branchId, balance]));
  const quantities = new Map(balances.map((row) => [`${row.branchId}:${row.productId}`, Number(row.quantity)]));
  return {
    products: rows.map(({ unitCode, ...row }) => {
      const known = !isServiceUnit(unitCode) && balances.some(({ productId }) => productId === row.row.id);
      if (!known) return toCatalogProduct(row, []);
      return toCatalogProduct(
        row,
        [...branches.values()].map(({ branchId, branchName, storeId }) => ({
          branchId,
          branchName,
          storeId,
          quantity: quantities.get(`${branchId}:${row.row.id}`) ?? 0,
        })),
      );
    }),
  };
}
