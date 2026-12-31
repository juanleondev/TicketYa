import { type Database, schema } from "@ticketya/erp-db";
import { sum, toQuantity } from "@ticketya/erp-db/decimal";
import type { Role } from "@ticketya/erp-db/roles";
import { limaDayRange } from "@ticketya/shared";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, notInArray, or, type SQL, sql } from "drizzle-orm";
import type { BranchAccess } from "../lib/branch-access";
import { fail } from "../lib/errors";
import { SERVICE_UNITS } from "../schemas/product-catalogs";
import { COST_ROLES } from "../schemas/products";
import type {
  ProductStock,
  StockListResponse,
  StockMovementsQuery,
  StockMovementsResponse,
  StockQuery,
} from "../schemas/stock";
import { hasCode, igvRateOf, paddedCode, searchProducts } from "./products";

const {
  despatchGuide,
  product,
  purchase,
  purchaseLine,
  registerSale,
  salesDocument,
  stockAdjustment,
  stockBalance,
  stockCount,
  stockMovement,
  stockTransfer,
  supplierCreditNote,
  unit,
  warehouse,
} = schema;

type Reader = Pick<Database, "select" | "selectDistinctOn">;
type Place = Pick<StockQuery, "branchId" | "warehouseId">;
/** Balances of a place, or of the whole company, with their warehouse. */
const inPlace = (tenantId: string, { branchId, warehouseId }: Place) =>
  and(
    eq(stockBalance.tenantId, tenantId),
    branchId ? eq(warehouse.branchId, branchId) : undefined,
    warehouseId ? eq(stockBalance.warehouseId, warehouseId) : undefined,
  );
const ofBalance = and(eq(warehouse.tenantId, stockBalance.tenantId), eq(warehouse.id, stockBalance.warehouseId));

const productFields = {
  id: product.id,
  code: product.code,
  sku: product.sku,
  name: product.name,
  active: product.active,
  deletedAt: product.deletedAt,
  unit: { id: unit.id, name: unit.name, sunatCode: unit.sunatCode },
};
const ofProduct = and(eq(unit.tenantId, product.tenantId), eq(unit.id, product.unitId));
type ProductFields = Omit<ProductStock["product"], "code" | "deletedAt"> & { code: number; deletedAt: Date | null };

/** Adds to each product what every warehouse has. */
async function withBalances(
  db: Reader,
  tenantId: string,
  place: Place,
  products: ProductFields[],
): Promise<ProductStock[]> {
  if (products.length === 0) return [];
  const ids = products.map(({ id }) => id);
  const rows = await db
    .select({
      productId: stockBalance.productId,
      warehouseId: stockBalance.warehouseId,
      branchId: warehouse.branchId,
      quantity: stockBalance.quantity,
    })
    .from(stockBalance)
    .innerJoin(warehouse, ofBalance)
    .where(and(inPlace(tenantId, place), inArray(stockBalance.productId, ids)))
    .orderBy(asc(warehouse.branchId), desc(warehouse.isDefault), asc(warehouse.id));
  return products.map((row) => {
    const warehouses = rows
      .filter(({ productId }) => productId === row.id)
      .map(({ productId: _, ...balance }) => balance);
    return {
      product: { ...row, code: paddedCode(row.code), deletedAt: row.deletedAt?.toISOString() ?? null },
      quantity: toQuantity(sum(warehouses.map(({ quantity }) => quantity))),
      warehouses,
    };
  });
}

/** Every active product, also without stock, and the others while something of them is left. Services have none. */
export async function listStock(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { code, branchId, warehouseId, level, page, pageSize, ...filter }: StockQuery,
): Promise<StockListResponse> {
  branches.readStockOfEveryBranch();
  const place = { branchId, warehouseId };
  const totals = db
    .select({
      productId: stockBalance.productId,
      quantity: sql<string>`sum(${stockBalance.quantity})`.as("total"),
      // Not the total: 5 in a warehouse and -5 in another is not nothing.
      some: sql<boolean>`bool_or(${stockBalance.quantity} <> 0)`.as("some"),
      short: sql<boolean>`bool_or(${stockBalance.quantity} < 0)`.as("short"),
    })
    .from(stockBalance)
    .innerJoin(warehouse, ofBalance)
    .where(inPlace(tenantId, place))
    .groupBy(stockBalance.productId)
    .as("totals");
  const total = sql`coalesce(${totals.quantity}, 0)`;
  // -5 in a warehouse must be found, also with 10 in another.
  const levels: Record<NonNullable<StockQuery["level"]>, SQL> = {
    positive: sql`${total} > 0`,
    zero: sql`${total} = 0`,
    negative: sql`${totals.short}`,
  };
  // One snapshot: otherwise a sale between two queries could show a product under the wrong level.
  return db.transaction(
    async (tx) => {
      const { where: found, orderBy } = await searchProducts(tx, tenantId, filter);
      const where = and(
        found,
        or(
          and(eq(product.active, true), isNull(product.deletedAt), notInArray(unit.sunatCode, SERVICE_UNITS)),
          totals.some,
        ),
        code ? hasCode(code) : undefined,
        level && levels[level],
      );
      const [count] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(product)
        .innerJoin(unit, ofProduct)
        .leftJoin(totals, eq(totals.productId, product.id))
        .where(where);
      const rows = await tx
        .select(productFields)
        .from(product)
        .innerJoin(unit, ofProduct)
        .leftJoin(totals, eq(totals.productId, product.id))
        .where(where)
        .orderBy(...orderBy)
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      return { page, pageSize, total: count?.total ?? 0, stock: await withBalances(tx, tenantId, place, rows) };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/** One product in the whole company. Also a deleted one: documents keep pointing to it. */
export async function getStock(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  id: string,
): Promise<ProductStock> {
  branches.readStockOfEveryBranch();
  const rows = await db
    .select(productFields)
    .from(product)
    .innerJoin(unit, ofProduct)
    .where(and(eq(product.tenantId, tenantId), eq(product.id, id)));
  const [found] = await withBalances(db, tenantId, {}, rows);
  return found ?? fail(404, "Producto no encontrado.");
}

type SourceType = (typeof stockMovement.$inferSelect)["sourceType"];
type SourceDocument = StockMovementsResponse["movements"][number]["source"]["document"];

type FindDocuments = (
  db: Reader,
  tenantId: string,
  ids: string[],
) => Promise<(NonNullable<SourceDocument> & { id: string })[]>;

const findSalesDocuments: FindDocuments = async (db, tenantId, ids) => {
  const { id, type, series, number } = salesDocument;
  const rows = await db
    .select({ id, type, series, number })
    .from(salesDocument)
    .where(and(eq(salesDocument.tenantId, tenantId), inArray(id, ids)));
  return rows.map((row) => ({ ...row, number: String(row.number) }));
};

/** How to find the number of a document. A new kind of document with a number adds itself here. */
const DOCUMENTS: Partial<Record<SourceType, FindDocuments>> = {
  sales_document: findSalesDocuments,
  credit_note: findSalesDocuments,
  transfer: async (db, tenantId, ids) => {
    const { id, number } = stockTransfer;
    const rows = await db
      .select({ id, number })
      .from(stockTransfer)
      .where(and(eq(stockTransfer.tenantId, tenantId), inArray(id, ids)));
    return rows.map((row) => ({ id: row.id, type: "transfer", series: null, number: String(row.number) }));
  },
  purchase: async (db, tenantId, ids) => {
    const { id, series, number } = purchase;
    const rows = await db
      .select({ id, series, number })
      .from(purchase)
      .where(and(eq(purchase.tenantId, tenantId), inArray(id, ids)));
    // A draft may have no number, but it moves nothing. Not `factura`: that would look like one of ours.
    return rows.map((row) => ({ ...row, type: "purchase", number: row.number ?? "" }));
  },
  supplier_credit_note: async (db, tenantId, ids) => {
    const { id, series, number } = supplierCreditNote;
    const rows = await db
      .select({ id, series, number })
      .from(supplierCreditNote)
      .where(and(eq(supplierCreditNote.tenantId, tenantId), inArray(id, ids)));
    return rows.map((row) => ({ ...row, type: "supplier_credit_note" }));
  },
  despatch_guide: async (db, tenantId, ids) => {
    const { id, series, number } = despatchGuide;
    const rows = await db
      .select({ id, series, number })
      .from(despatchGuide)
      .where(and(eq(despatchGuide.tenantId, tenantId), inArray(id, ids)));
    return rows.map((row) => ({ ...row, type: "despatch_guide", number: String(row.number) }));
  },
  sale_note: async (db, tenantId, ids) => {
    const { saleNoteId, series, number } = registerSale;
    const rows = await db
      .select({ id: saleNoteId, series, number })
      .from(registerSale)
      .where(and(eq(registerSale.tenantId, tenantId), inArray(saleNoteId, ids)));
    return rows.map((row) => ({ ...row, type: "sale_note", number: String(row.number) }));
  },
  adjustment: async (db, tenantId, ids) => {
    const { id, number } = stockAdjustment;
    const rows = await db
      .select({ id, number })
      .from(stockAdjustment)
      .where(and(eq(stockAdjustment.tenantId, tenantId), inArray(id, ids)));
    return rows.map((row) => ({ id: row.id, type: "adjustment", series: null, number: String(row.number) }));
  },
  stock_count: async (db, tenantId, ids) => {
    const { id, number } = stockCount;
    const rows = await db
      .select({ id, number })
      .from(stockCount)
      .where(and(eq(stockCount.tenantId, tenantId), inArray(id, ids)));
    return rows.map((row) => ({ id: row.id, type: "stock_count", series: null, number: String(row.number) }));
  },
};

/** The document of each movement of a page, with one query for each kind. */
async function findDocuments(
  db: Reader,
  tenantId: string,
  rows: readonly Pick<typeof stockMovement.$inferSelect, "sourceType" | "sourceId">[],
) {
  const found = new Map<string, NonNullable<SourceDocument>>();
  await Promise.all(
    Object.entries(DOCUMENTS).map(async ([type, find]) => {
      const ids = [...new Set(rows.flatMap((row) => (row.sourceType === type ? [row.sourceId] : [])))];
      if (ids.length === 0) return;
      for (const { id, ...document } of await find(db, tenantId, ids)) found.set(`${type} ${id}`, document);
    }),
  );
  return (type: SourceType, id: string): SourceDocument => found.get(`${type} ${id}`) ?? null;
}

/**
 * The IGV paid on top of the cost of each movement. A movement only copies the net cost of a purchase: its own,
 * or the last one of the product when it moved. So it is found by that cost.
 */
async function findIgvRates(
  db: Reader,
  tenantId: string,
  rows: readonly Pick<typeof stockMovement.$inferSelect, "productId" | "unitCost" | "sourceType" | "sourceId">[],
) {
  const costs = [...new Set(rows.flatMap(({ unitCost }) => unitCost ?? []))];
  const own = [...new Set(rows.flatMap((row) => (row.sourceType === "purchase" ? [row.sourceId] : [])))];
  const rates = new Map<string, string>();
  if (costs.length === 0) return () => null;
  const { productId, netCostPen, igvType, purchaseId } = purchaseLine;
  const columns = { productId, netCostPen, igvType, purchaseId, igvRate: purchase.igvRate };
  const where = and(
    eq(purchaseLine.tenantId, tenantId),
    inArray(productId, [...new Set(rows.map((row) => row.productId))]),
    inArray(netCostPen, costs),
    isNull(purchaseLine.deletedAt),
    // Also the void ones: their movements stay.
    isNotNull(purchase.registeredAt),
  );
  const ofLine = and(eq(purchase.tenantId, purchaseLine.tenantId), eq(purchase.id, purchaseId));
  const [latest, ofSource] = await Promise.all([
    db
      .selectDistinctOn([productId, netCostPen], columns)
      .from(purchaseLine)
      .innerJoin(purchase, ofLine)
      .where(where)
      .orderBy(productId, netCostPen, desc(purchase.registeredAt)),
    own.length === 0
      ? []
      : db
          .select(columns)
          .from(purchaseLine)
          .innerJoin(purchase, ofLine)
          .where(and(where, inArray(sql`${purchaseId}::text`, own))),
  ]);
  const key = (product: string, cost: string | null, source = "") => [product, cost, source].join(" ");
  for (const row of latest) rates.set(key(row.productId, row.netCostPen), igvRateOf(row.igvType, row.igvRate));
  for (const row of ofSource)
    rates.set(key(row.productId, row.netCostPen, row.purchaseId), igvRateOf(row.igvType, row.igvRate));
  return ({ productId, unitCost, sourceId }: (typeof rows)[number]) =>
    rates.get(key(productId, unitCost, sourceId)) ?? rates.get(key(productId, unitCost)) ?? null;
}

/** Newest first, in the order the balances changed. Only of the branches they read. */
export async function listMovements(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  roles: readonly Role[],
  { productId, branchId, warehouseId, sourceId, from, to, page, pageSize }: StockMovementsQuery,
): Promise<StockMovementsResponse> {
  const where = and(
    eq(stockMovement.tenantId, tenantId),
    branches.where(warehouse.branchId, branchId),
    warehouseId ? eq(stockMovement.warehouseId, warehouseId) : undefined,
    productId ? eq(stockMovement.productId, productId) : undefined,
    sourceId ? eq(stockMovement.sourceId, sourceId) : undefined,
    from ? gte(stockMovement.createdAt, limaDayRange(from, from).start) : undefined,
    to ? lt(stockMovement.createdAt, limaDayRange(to, to).end) : undefined,
  );
  const ofMovement = and(eq(warehouse.tenantId, stockMovement.tenantId), eq(warehouse.id, stockMovement.warehouseId));
  const [[count], rows] = await Promise.all([
    db.select({ total: sql<number>`count(*)::int` }).from(stockMovement).innerJoin(warehouse, ofMovement).where(where),
    db
      .select({
        row: stockMovement,
        branchId: warehouse.branchId,
        product: { id: product.id, code: product.code, sku: product.sku, name: product.name },
      })
      .from(stockMovement)
      .innerJoin(warehouse, ofMovement)
      .innerJoin(product, and(eq(product.tenantId, stockMovement.tenantId), eq(product.id, stockMovement.productId)))
      .where(where)
      // Two of the same product and warehouse may share the millisecond, never the sequence.
      .orderBy(desc(stockMovement.createdAt), desc(stockMovement.sequence), desc(stockMovement.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  const documentOf = await findDocuments(
    db,
    tenantId,
    rows.map(({ row }) => row),
  );
  const seesCost = roles.some((role) => COST_ROLES.includes(role));
  const igvRateOfCost = await findIgvRates(db, tenantId, seesCost ? rows.map(({ row }) => row) : []);
  return {
    page,
    pageSize,
    total: count?.total ?? 0,
    movements: rows.map(({ row, branchId, product: { code, ...about } }) => ({
      id: row.id,
      product: { ...about, code: paddedCode(code) },
      branchId,
      warehouseId: row.warehouseId,
      quantity: row.quantity,
      balance: row.balance,
      unit: { name: row.unitName, sunatCode: row.unitSunatCode },
      reason: row.reason,
      source: {
        type: row.sourceType,
        id: row.sourceId,
        line: row.sourceLine,
        document: documentOf(row.sourceType, row.sourceId),
      },
      reversesId: row.reversesId,
      occurredAt: row.occurredAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      userId: row.userId,
      ...(seesCost && { unitCost: row.unitCost, unitCostIgvRate: igvRateOfCost(row) }),
    })),
  };
}

/**
 * Daily check, for every business: each balance is the sum of its movements, which are numbered without
 * gaps. A difference is a bug or a change made by hand, so it fails and names them; it corrects nothing.
 */
export async function checkStock(db: Database): Promise<void> {
  // One statement, so it sees every movement with its balance, even while others sell.
  const { rows } = await db.execute<{ tenant_id: string; product_id: string; warehouse_id: string }>(sql`
    with moved as (
      select tenant_id, product_id, warehouse_id, sum(quantity) as quantity, count(*) as movements, max(sequence) as last
      from stock_movement group by tenant_id, product_id, warehouse_id
    )
    select tenant_id, product_id, warehouse_id
    from moved full join stock_balance b using (tenant_id, product_id, warehouse_id)
    -- What was counted and never moved has a balance of zero.
    where coalesce(moved.quantity, 0) is distinct from b.quantity
      or coalesce(moved.last, 0) is distinct from b.last_sequence
      or coalesce(moved.movements, 0) is distinct from b.last_sequence
    order by 1, 2, 3`);
  if (rows.length === 0) return;
  for (const row of rows.slice(0, 100)) {
    console.error(
      `Stock does not match: tenant ${row.tenant_id} product ${row.product_id} warehouse ${row.warehouse_id}`,
    );
  }
  if (rows.length > 100) console.error(`And ${rows.length - 100} more`);
  throw new Error(`${rows.length} stock balances do not match their movements`);
}
