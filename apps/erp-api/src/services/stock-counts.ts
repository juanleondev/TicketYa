import { type Database, schema } from "@ticketya/erp-db";
import { decimal, toQuantity } from "@ticketya/erp-db/decimal";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import type { BranchAccess } from "../lib/branch-access";
import { conflicts, fail } from "../lib/errors";
import { nextNumber } from "../lib/numbers";
import type { Write } from "../lib/write";
import type {
  CancelCountRequest,
  Count,
  CountDetail,
  CountLine,
  CountLinesQuery,
  CountLinesResponse,
  CountListQuery,
  CountsResponse,
  SaveCountLinesRequest,
  StartCountRequest,
} from "../schemas/stock-counts";
import { holdActiveWarehouse } from "./branches";
import { families } from "./product-catalogs";
import { describeLine, holdProducts, PRODUCT_NOT_FOUND, paddedCode, searchProducts } from "./products";
import { moveStock } from "./stock";

const { product, productFamily, stockBalance, stockCount, stockCountLine, stockMovement, unit, warehouse } = schema;
type CountRow = typeof stockCount.$inferSelect;
type Reader = Pick<Database, "select">;

const NOT_FOUND = "Conteo no encontrado.";
/** How far ahead the clock of a device may be. */
const CLOCK_SLACK_MS = 5 * 60_000;
/** Rows per query, far from the 65,535 parameters Postgres accepts. */
const CHUNK = 1000;

const onConflict = conflicts({
  stock_count_line_open_idx: "Uno de estos productos ya está en otro conteo abierto de este almacén.",
});

const selectCounts = (db: Reader) =>
  db
    .select({
      row: stockCount,
      warehouse: { id: warehouse.id, name: warehouse.name },
      family: { id: productFamily.id, name: productFamily.name },
    })
    .from(stockCount)
    .innerJoin(warehouse, and(eq(warehouse.tenantId, stockCount.tenantId), eq(warehouse.id, stockCount.warehouseId)))
    .leftJoin(
      productFamily,
      and(eq(productFamily.tenantId, stockCount.tenantId), eq(productFamily.id, stockCount.familyId)),
    );
type Joined = Awaited<ReturnType<typeof selectCounts>>[number];

function toCount({ row, warehouse, family }: Joined): Count {
  const { id, number, status, branchId, note, startedBy, appliedBy, cancelledBy, cancelReason } = row;
  return {
    id,
    number,
    status,
    branchId,
    warehouse,
    family,
    note,
    startedAt: row.startedAt.toISOString(),
    startedBy,
    appliedAt: row.appliedAt?.toISOString() ?? null,
    appliedBy,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    cancelledBy,
    cancelReason,
  };
}

/** The last one first. */
export async function listCounts(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { branchId, status, page, pageSize }: CountListQuery,
): Promise<CountsResponse> {
  const where = and(
    eq(stockCount.tenantId, tenantId),
    branches.where(stockCount.branchId, branchId),
    status ? eq(stockCount.status, status) : undefined,
  );
  const [total, rows] = await Promise.all([
    db.$count(stockCount, where),
    selectCounts(db)
      .where(where)
      .orderBy(desc(stockCount.number))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { page, pageSize, total, counts: rows.map(toCount) };
}

const isCounted = isNotNull(stockCountLine.countedQuantity);

/**
 * What the stock was when each product was counted: what it is now without what moved after that. So
 * what is sold during the count, before or after reaching the product, is never taken for a difference; nor is a sale
 * made offline before counting, if it arrives before the count is applied. For a product nobody
 * counted, what it is now. Read it in one query, so that the balance and its movements agree.
 */
function expected({ tenantId, warehouseId, startedAt }: CountRow): SQL<string> {
  // Nothing recorded long before the count moved after it. Only so that Postgres reads less.
  const since = new Date(startedAt.getTime() - 24 * 60 * 60_000);
  return sql`coalesce(${stockCountLine.expectedQuantity}, coalesce(${stockBalance.quantity}, 0) - coalesce((
    select sum(${stockMovement.quantity}) from ${stockMovement}
    where ${stockMovement.tenantId} = ${tenantId} and ${stockMovement.productId} = ${product.id}
      and ${stockMovement.warehouseId} = ${warehouseId}
      and ${stockMovement.createdAt} > ${since.toISOString()}::timestamptz
      and ${stockCountLine.countedQuantity} is not null and ${stockMovement.occurredAt} > ${stockCountLine.countedAt}
  ), 0))`;
}

/** What is left to count and what was counted. Of one that is not open, only what was counted. */
function inCount({ status, familyId }: CountRow): SQL | undefined {
  if (status !== "open") return isCounted;
  const there = or(eq(product.active, true), ne(stockBalance.quantity, "0"));
  return or(isCounted, and(isNull(product.deletedAt), there, familyId ? eq(product.familyId, familyId) : undefined));
}

const joinLines = ({ tenantId, id, warehouseId }: CountRow) => ({
  line: and(
    eq(stockCountLine.tenantId, tenantId),
    eq(stockCountLine.countId, id),
    eq(stockCountLine.productId, product.id),
  ),
  balance: and(
    eq(stockBalance.tenantId, tenantId),
    eq(stockBalance.warehouseId, warehouseId),
    eq(stockBalance.productId, product.id),
  ),
});

function selectLines(db: Reader, count: CountRow) {
  const { line, balance } = joinLines(count);
  return db
    .select({
      line: stockCountLine,
      expected: sql<string>`${expected(count)}`,
      product: { id: product.id, code: product.code, sku: product.sku, name: product.name },
      unit: unit.name,
    })
    .from(product)
    .innerJoin(unit, and(eq(unit.tenantId, product.tenantId), eq(unit.id, product.unitId)))
    .leftJoin(stockCountLine, line)
    .leftJoin(stockBalance, balance);
}

function toLine(row: Awaited<ReturnType<typeof selectLines>>[number]): CountLine {
  const line = row.line?.countedQuantity ? row.line : null;
  const counted = line?.countedQuantity ?? null;
  return {
    product: {
      ...row.product,
      code: paddedCode(row.product.code),
      name: line?.productName ?? row.product.name,
      unit: line?.unitName ?? row.unit,
    },
    countedQuantity: counted,
    countedAt: line?.countedAt.toISOString() ?? null,
    countedBy: line?.countedBy ?? null,
    expectedQuantity: toQuantity(row.expected),
    difference: counted === null ? null : toQuantity(decimal(counted).minus(row.expected)),
  };
}

async function findCount(db: Reader, tenantId: string, branches: BranchAccess, id: string): Promise<Joined> {
  const [found] = await selectCounts(db).where(
    and(eq(stockCount.tenantId, tenantId), eq(stockCount.id, id), branches.where(stockCount.branchId)),
  );
  return found ?? fail(404, NOT_FOUND);
}

export async function getCount(db: Reader, tenantId: string, branches: BranchAccess, id: string): Promise<CountDetail> {
  const found = await findCount(db, tenantId, branches, id);
  const { line, balance } = joinLines(found.row);
  const number = (condition: SQL) => sql<number>`(count(*) filter (where ${condition}))::int`;
  const [totals] = await db
    .select({
      pending: number(isNull(stockCountLine.countedQuantity)),
      counted: number(isCounted),
      different: number(sql`${isCounted} and ${stockCountLine.countedQuantity} <> ${expected(found.row)}`),
    })
    .from(product)
    .leftJoin(stockCountLine, line)
    .leftJoin(stockBalance, balance)
    .where(and(eq(product.tenantId, tenantId), inCount(found.row)));
  return { ...toCount(found), ...(totals ?? { pending: 0, counted: 0, different: 0 }) };
}

/** By name: the products to count, what was counted and how much it differs. */
export async function listCountLines(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  id: string,
  { q, state, page, pageSize }: CountLinesQuery,
): Promise<CountLinesResponse> {
  const { row: count } = await findCount(db, tenantId, branches, id);
  const { where: found, orderBy } = await searchProducts(db, tenantId, { q });
  const states = {
    pending: isNull(stockCountLine.countedQuantity),
    counted: isCounted,
    different: and(isCounted, sql`${stockCountLine.countedQuantity} <> ${expected(count)}`),
  };
  const where = and(found, inCount(count), state && states[state]);
  const { line, balance } = joinLines(count);
  const [[total], rows] = await Promise.all([
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(product)
      .leftJoin(stockCountLine, line)
      .leftJoin(stockBalance, balance)
      .where(where),
    selectLines(db, count)
      .where(where)
      .orderBy(...orderBy)
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { page, pageSize, total: total?.total ?? 0, lines: rows.map(toLine) };
}

/** It stops nothing: everyone keeps selling. */
export async function startCount(w: Write, input: StartCountRequest): Promise<CountDetail> {
  const { tx, tenantId, userId, branches, audit } = w;
  const { branchId } = await holdActiveWarehouse(w, input.warehouseId);
  if (input.familyId) {
    const [family] = await tx
      .select({ id: productFamily.id })
      .from(productFamily)
      .where(
        and(
          eq(productFamily.tenantId, tenantId),
          eq(productFamily.id, input.familyId),
          isNull(productFamily.deletedAt),
        ),
      )
      .for("share");
    if (!family) fail(404, families.notFound);
  }
  const [row] = await tx
    .insert(stockCount)
    .values({
      ...input,
      tenantId,
      branchId,
      number: await nextNumber(w, stockCount),
      startedAt: new Date(),
      startedBy: userId,
    })
    .returning();
  if (!row) throw new Error("The count was not inserted");
  await audit({ action: "stock_count.started", entity: "stock_count", entityId: row.id, after: row });
  return getCount(tx, tenantId, branches, row.id);
}

/** Several people count at once with `share`; whoever applies or cancels waits for them. */
async function lockOpen(w: Write, id: string, lock: "share" | "no key update"): Promise<CountRow> {
  const { tx, tenantId, branches } = w;
  const [row] = await tx
    .select()
    .from(stockCount)
    .where(and(eq(stockCount.tenantId, tenantId), eq(stockCount.id, id), branches.where(stockCount.branchId)))
    .for(lock);
  if (!row) fail(404, NOT_FOUND);
  branches.assertCanWrite(row.branchId, NOT_FOUND);
  if (row.status !== "open") {
    fail(409, `El conteo ${row.number} ya fue ${row.status === "applied" ? "aplicado" : "anulado"}.`);
  }
  return row;
}

/** Saves what was counted. It replaces what those products had, and moves no stock yet. */
export async function saveCountLines(w: Write, id: string, input: SaveCountLinesRequest): Promise<CountLine[]> {
  const { tx, tenantId, userId, audit } = w;
  const count = await lockOpen(w, id, "share");
  const now = Date.now();
  // In the same order as everyone else.
  const lines = [...input.lines].sort((a, b) => (a.productId < b.productId ? -1 : 1));
  const ids = lines.map((line) => line.productId);
  const products = await holdProducts(tx, tenantId, ids, { includeInactive: true });
  const values = lines.map(({ productId, quantity, countedAt }) => {
    const row = products.get(productId);
    if (!row || row.deletedAt) fail(404, PRODUCT_NOT_FOUND);
    const at = countedAt ? Date.parse(countedAt) : now;
    if (at < count.startedAt.getTime())
      fail(400, "La hora en que contaste no puede ser anterior al inicio del conteo.");
    if (at > now + CLOCK_SLACK_MS) fail(400, "La hora en que contaste no puede ser futura.");
    return {
      tenantId,
      countId: id,
      warehouseId: count.warehouseId,
      productId,
      productName: row.name,
      unitName: row.unit.name,
      countedQuantity: quantity === null ? null : toQuantity(quantity),
      countedAt: new Date(Math.min(at, now)),
      countedBy: userId,
    };
  });
  const mine = and(eq(stockCountLine.tenantId, tenantId), eq(stockCountLine.countId, id));
  const before = await tx
    .select()
    .from(stockCountLine)
    .where(and(mine, inArray(stockCountLine.productId, ids)))
    .orderBy(asc(stockCountLine.productId))
    .for("no key update");
  await tx
    .insert(stockCountLine)
    .values(values)
    .onConflictDoUpdate({
      target: [stockCountLine.tenantId, stockCountLine.countId, stockCountLine.productId],
      set: {
        productName: sql`excluded.product_name`,
        unitName: sql`excluded.unit_name`,
        countedQuantity: sql`excluded.counted_quantity`,
        countedAt: sql`excluded.counted_at`,
        countedBy: sql`excluded.counted_by`,
        updatedAt: new Date(),
      },
    })
    .catch(onConflict);
  const quantitiesOf = (rows: { productId: string; countedQuantity: string | null }[]) =>
    rows.flatMap(({ productId, countedQuantity }) =>
      countedQuantity === null
        ? []
        : [describeLine({ code: products.get(productId)?.code ?? 0, quantity: countedQuantity })],
    );
  await audit({
    action: "stock_count.counted",
    entity: "stock_count",
    entityId: id,
    before: { lines: quantitiesOf(before) },
    after: { lines: quantitiesOf(values) },
  });
  const rows = await selectLines(tx, count)
    .where(and(eq(product.tenantId, tenantId), inArray(product.id, ids)))
    .orderBy(asc(product.id));
  return rows.map(toLine);
}

/** The differences enter the stock. What nobody counted stays as it is: to say there is none, count `"0"`. */
export async function applyCount(w: Write, id: string): Promise<CountDetail> {
  const { tx, tenantId, userId, branches, audit } = w;
  const before = await lockOpen(w, id, "no key update");
  const rows = await selectLines(tx, before).where(and(eq(product.tenantId, tenantId), isCounted));
  if (rows.length === 0) fail(409, "Todavía no contaste ningún producto.");
  const lines = rows.map(({ line, expected }) => {
    if (!line?.countedQuantity) throw new Error("A line that was not counted");
    const { id, productId, countedQuantity } = line;
    return { id, productId, expected, difference: toQuantity(decimal(countedQuantity).minus(expected)) };
  });
  const appliedAt = new Date();
  const { movements } = await moveStock(
    w,
    { type: "stock_count", id, occurredAt: appliedAt },
    lines.map(({ id, productId, difference }) => ({
      line: id,
      productId,
      warehouseId: before.warehouseId,
      reason: "count",
      quantity: difference,
    })),
  );
  for (let i = 0; i < lines.length; i += CHUNK) {
    const pairs = lines.slice(i, i + CHUNK).map((line) => sql`(${line.id}::uuid, ${line.expected}::numeric)`);
    await tx
      .update(stockCountLine)
      .set({ expectedQuantity: sql`stock.quantity` })
      .from(sql`(values ${sql.join(pairs, sql`, `)}) as stock (id, quantity)`)
      .where(and(eq(stockCountLine.tenantId, tenantId), sql`${stockCountLine.id} = stock.id`));
  }
  const after = await close(w, id, { status: "applied", appliedAt, appliedBy: userId });
  await audit({
    action: "stock_count.applied",
    entity: "stock_count",
    entityId: id,
    before,
    // Not the products, which can be thousands: they stay in the count.
    after: { ...after, counted: lines.length, different: movements.length },
  });
  return getCount(tx, tenantId, branches, id);
}

export async function cancelCount(w: Write, id: string, { reason }: CancelCountRequest): Promise<CountDetail> {
  const { tx, tenantId, userId, branches, audit } = w;
  const before = await lockOpen(w, id, "no key update");
  const changes = { status: "cancelled", cancelledAt: new Date(), cancelledBy: userId, cancelReason: reason } as const;
  const after = await close(w, id, changes);
  await audit({ action: "stock_count.cancelled", entity: "stock_count", entityId: id, before, after });
  return getCount(tx, tenantId, branches, id);
}

/** Its products can be counted again in another one. */
async function close({ tx, tenantId }: Write, id: string, changes: Partial<CountRow>) {
  await tx
    .update(stockCountLine)
    .set({ open: false })
    .where(and(eq(stockCountLine.tenantId, tenantId), eq(stockCountLine.countId, id)));
  const [row] = await tx
    .update(stockCount)
    .set(changes)
    .where(and(eq(stockCount.tenantId, tenantId), eq(stockCount.id, id)))
    .returning();
  return row;
}
