import { type Database, schema } from "@ticketya/erp-db";
import { decimal, toQuantity } from "@ticketya/erp-db/decimal";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { BranchAccess } from "../lib/branch-access";
import { conflicts, fail } from "../lib/errors";
import { nextNumber } from "../lib/numbers";
import type { Write } from "../lib/write";
import { SERVICE_UNITS } from "../schemas/product-catalogs";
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
import { assertHasStock, holdStock, moveStock } from "./stock";

const { product, productFamily, stockBalance, stockCount, stockCountLine, stockMovement, unit, warehouse } = schema;
type CountRow = typeof stockCount.$inferSelect;
type Reader = Pick<Database, "select">;

const NOT_FOUND = "Conteo no encontrado.";
/** How wrong the clock of a device may be, or a time written without its seconds. */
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
 * Whether a movement was of goods that moved after someone counted them. Not what another count
 * corrected, which was already so on the shelf; nor what the ERP knew when they were counted, whatever the clock of the
 * register says.
 */
const movedLater = and(
  eq(stockMovement.tenantId, stockCountLine.tenantId),
  eq(stockMovement.productId, stockCountLine.productId),
  eq(stockMovement.warehouseId, stockCountLine.warehouseId),
  ne(stockMovement.reason, "count"),
  sql`least(${stockMovement.occurredAt}, ${stockMovement.createdAt}) > ${stockCountLine.countedAt}`,
);

/**
 * What the stock was when each product was counted: what it is now without what moved after that. So
 * what is sold during the count, before or after reaching the product, is never taken for a difference; nor is a sale
 * made offline before counting. For a product nobody counted, what it is now. Read it in one query, so that the
 * balance and its movements agree.
 */
const expected = sql<string>`coalesce(${stockCountLine.expectedQuantity}, coalesce(${stockBalance.quantity}, 0) - coalesce((
  select sum(${stockMovement.quantity}) from ${stockMovement}
  where ${stockCountLine.countedQuantity} is not null and ${movedLater}
), 0))`;

/** What is left to count and what was counted. Of one that is not open, only what was counted. */
function inCount({ tenantId, status, familyId }: CountRow): SQL | undefined {
  if (status !== "open") return isCounted;
  const goods = sql`${product.unitId} not in (
    select ${unit.id} from ${unit} where ${unit.tenantId} = ${tenantId} and ${inArray(unit.sunatCode, SERVICE_UNITS)})`;
  // The same ones `assertHasStock` accepts, without the inactive ones that have nothing left.
  const there = or(ne(stockBalance.quantity, "0"), and(isNull(product.deletedAt), eq(product.active, true), goods));
  return or(isCounted, and(there, familyId ? eq(product.familyId, familyId) : undefined));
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
      expected,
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
      different: number(sql`${isCounted} and ${stockCountLine.countedQuantity} <> ${expected}`),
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
    different: and(isCounted, sql`${stockCountLine.countedQuantity} <> ${expected}`),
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

/** One at a time: who counts, applies or cancels. */
export async function lockOpenCount(w: Write, id: string): Promise<CountRow> {
  const { tx, tenantId, branches } = w;
  const [row] = await tx
    .select()
    .from(stockCount)
    .where(and(eq(stockCount.tenantId, tenantId), eq(stockCount.id, id), branches.where(stockCount.branchId)))
    .for("no key update");
  if (!row) fail(404, NOT_FOUND);
  branches.assertCanWrite(row.branchId, NOT_FOUND);
  if (row.status !== "open") {
    fail(409, `El conteo ${row.number} ya fue ${row.status === "applied" ? "aplicado" : "anulado"}.`);
  }
  return row;
}

/** A product that has to be counted again, and why. */
interface Refused {
  productId: string;
  message: string;
}

/** A count that was applied and saw the goods later knows better. */
async function findOutdated({ tx, tenantId }: Write, id: string, productIds: string[]): Promise<Refused[]> {
  const newer = alias(stockCountLine, "newer");
  const rows = await tx
    .select({ productId: stockCountLine.productId, name: stockCountLine.productName, number: stockCount.number })
    .from(stockCountLine)
    .innerJoin(
      newer,
      and(
        eq(newer.tenantId, stockCountLine.tenantId),
        eq(newer.productId, stockCountLine.productId),
        eq(newer.warehouseId, stockCountLine.warehouseId),
        // At the same time too: nobody could say which of them saw what arrived in between.
        gte(newer.countedAt, stockCountLine.countedAt),
        isNotNull(newer.expectedQuantity),
      ),
    )
    .innerJoin(stockCount, and(eq(stockCount.tenantId, tenantId), eq(stockCount.id, newer.countId)))
    .where(
      and(
        eq(stockCountLine.tenantId, tenantId),
        eq(stockCountLine.countId, id),
        inArray(stockCountLine.productId, productIds),
        isCounted,
      ),
    );
  return rows.map(({ productId, name, number }) => ({
    productId,
    message: `El conteo ${number} contó "${name}" después de esa hora. Cuéntalo de nuevo.`,
  }));
}

/**
 * For what is typed later. Someone registered in between something that says a day but not its hour, or that corrects the
 * stock: it may have been on the shelf already, or not, and only who counts it again knows.
 */
async function findUnclear({ tx, tenantId }: Write, id: string, productIds: string[]): Promise<Refused[]> {
  const rows = await tx
    .select({ productId: stockCountLine.productId, name: stockCountLine.productName })
    .from(stockCountLine)
    .innerJoin(
      stockMovement,
      and(
        eq(stockMovement.tenantId, stockCountLine.tenantId),
        eq(stockMovement.productId, stockCountLine.productId),
        eq(stockMovement.warehouseId, stockCountLine.warehouseId),
        gt(stockMovement.createdAt, stockCountLine.countedAt),
      ),
    )
    .where(
      and(
        eq(stockCountLine.tenantId, tenantId),
        eq(stockCountLine.countId, id),
        inArray(stockCountLine.productId, productIds),
        isCounted,
        or(
          inArray(stockMovement.sourceType, ["adjustment", "purchase", "supplier_credit_note"]),
          eq(stockMovement.reason, "transfer_in"),
          // An undone sale or guide.
          and(
            inArray(stockMovement.sourceType, ["sales_document", "despatch_guide"]),
            isNotNull(stockMovement.reversesId),
          ),
          // A cancelled one.
          and(eq(stockMovement.reason, "transfer_out"), isNotNull(stockMovement.reversesId)),
        ),
      ),
    );
  return rows.map(({ productId, name }) => ({
    productId,
    message: `Después de esa hora se registró un ingreso, devolución o ajuste de "${name}". Cuéntalo de nuevo.`,
  }));
}

/** Nobody replaces what someone else counted without having seen it. */
function assertReplaces({ lines }: SaveCountLinesRequest, before: (typeof stockCountLine.$inferSelect)[]) {
  const counted = new Map(before.map((row) => [row.productId, row]));
  for (const { productId, replaces } of lines) {
    const row = counted.get(productId);
    const quantity = row?.countedQuantity ?? null;
    if (replaces === undefined || (replaces && toQuantity(replaces)) === quantity) continue;
    fail(
      412,
      row && quantity !== null
        ? `"${row.productName}" ya se contó: ${decimal(quantity).toFixed()}. Revísalo y guarda de nuevo para reemplazarlo.`
        : `Alguien quitó ${row ? `"${row.productName}"` : "un producto"} del conteo. Revísalo y guarda de nuevo.`,
    );
  }
}

/** The index would refuse it too, without saying which one. */
async function assertNotElsewhere({ tx, tenantId }: Write, { id, warehouseId }: CountRow, productIds: string[]) {
  const [found] = await tx
    .select({ name: stockCountLine.productName, number: stockCount.number })
    .from(stockCountLine)
    .innerJoin(stockCount, and(eq(stockCount.tenantId, tenantId), eq(stockCount.id, stockCountLine.countId)))
    .where(
      and(
        eq(stockCountLine.tenantId, tenantId),
        eq(stockCountLine.warehouseId, warehouseId),
        eq(stockCountLine.open, true),
        ne(stockCountLine.countId, id),
        inArray(stockCountLine.productId, productIds),
        isCounted,
      ),
    )
    .limit(1);
  if (found) fail(409, `"${found.name}" ya está en el conteo ${found.number}, que sigue abierto.`);
}

/**
 * Saves what was counted. It replaces what those products had, and moves no stock yet. With `onRefused`, it is told
 * every product that has to be counted again, once or more, and has to undo it all.
 */
export async function saveCountLines(
  w: Write,
  id: string,
  input: SaveCountLinesRequest,
  onRefused?: (productId: string) => void,
): Promise<CountLine[]> {
  const { tx, tenantId, userId, audit } = w;
  const count = await lockOpenCount(w, id);
  const now = Date.now();
  // In the same order as everyone else.
  const lines = [...input.lines].sort((a, b) => (a.productId < b.productId ? -1 : 1));
  const ids = lines.map((line) => line.productId);
  const products = await holdProducts(tx, tenantId, ids, { includeInactive: true });
  const startedAt = count.startedAt.getTime();
  const values = lines.map(({ productId, quantity, countedAt }) => {
    const row = products.get(productId) ?? fail(404, PRODUCT_NOT_FOUND);
    const at = countedAt ? Date.parse(countedAt) : now;
    if (at < startedAt - CLOCK_SLACK_MS)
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
      countedAt: new Date(Math.max(startedAt, Math.min(at, now))),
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
  assertReplaces(input, before);
  const counted = lines.flatMap(({ productId, quantity }) => (quantity === null ? [] : [productId]));
  await assertNotElsewhere(w, count, counted);
  // What is already in the count can always be corrected.
  const there = new Set(before.map((row) => row.productId));
  await assertHasStock(w, count.warehouseId, new Map([...products].filter(([productId]) => !there.has(productId))));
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
  for (const { productId, message } of [...(await findOutdated(w, id, ids)), ...(await findUnclear(w, id, ids))]) {
    if (!onRefused) fail(409, message);
    onRefused(productId);
  }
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
  const before = await lockOpenCount(w, id);
  const counted = and(eq(stockCountLine.tenantId, tenantId), eq(stockCountLine.countId, id), isCounted);
  const rows = await tx.select().from(stockCountLine).where(counted);
  if (rows.length === 0) fail(409, "Todavía no contaste ningún producto.");
  // Before reading what moved: a late sale is either there already or waits for this count.
  const balanceOf = await holdStock(w, rows);
  const later = await tx
    .select({ id: stockCountLine.id, quantity: sql<string>`sum(${stockMovement.quantity})` })
    .from(stockCountLine)
    .innerJoin(stockMovement, movedLater)
    .where(counted)
    .groupBy(stockCountLine.id);
  const moved = new Map(later.map((row) => [row.id, row.quantity]));
  // The same as `expected`.
  const lines = rows.map((row) => {
    const expected = decimal(balanceOf(row)).minus(moved.get(row.id) ?? "0");
    const difference = toQuantity(decimal(row.countedQuantity ?? "0").minus(expected));
    return { id: row.id, productId: row.productId, expected: toQuantity(expected), difference };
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
  const count = toCount(await findCount(tx, tenantId, branches, id));
  return { ...count, pending: 0, counted: lines.length, different: movements.length };
}

export async function cancelCount(w: Write, id: string, { reason }: CancelCountRequest): Promise<CountDetail> {
  const { tx, tenantId, userId, branches, audit } = w;
  const before = await lockOpenCount(w, id);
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
