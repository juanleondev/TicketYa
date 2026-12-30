import { schema } from "@ticketya/erp-db";
import { type Decimal, decimal, sum, toQuantity, toUnitPrice } from "@ticketya/erp-db/decimal";
import { limaDayRange, newId, toLimaDateString } from "@ticketya/shared";
import { and, asc, between, eq, gt, gte, inArray, isNotNull, isNull, ne, type SQL, sql } from "drizzle-orm";
import { conflicts, fail } from "../lib/errors";
import { sha256 } from "../lib/idempotency";
import type { Write } from "../lib/write";
import type { CountedAnswer, CountedProducts } from "../schemas/fields";
import { isServiceUnit } from "../schemas/product-catalogs";
import { holdActiveWarehouse } from "./branches";
import { holdProducts, PRODUCT_NOT_FOUND, paddedCode } from "./products";

const { branch, company, product, stockBalance, stockCount, stockCountLine, stockMovement, warehouse } = schema;
export type StockMovementRow = typeof stockMovement.$inferSelect;
/** The `w` of a write. Queues have no user and pass `userId: null` and `systemBranches()`. */
type Hold = Pick<Write, "tx" | "tenantId" | "branches"> & { userId: string | null };

/** The document that moves stock. */
export interface StockSource {
  type: schema.StockSourceType;
  /** As its row has it, not as a request sent it. */
  id: string;
  /**
   * When the goods moved, if it was not now. If they were counted after that, the balance does not change: see
   * `alreadyCounted`. So it must be sure: do not pass the clock of a register, or a day without its hour, unchecked.
   */
  occurredAt?: Date | ((productId: string) => Date);
}

export interface StockLine {
  /** Which line of the document: its id or its number. It moves stock only once. */
  line: string;
  productId: string;
  warehouseId: string;
  reason: schema.StockReason;
  /**
   * In the unit of the product, 4 decimals at most. Always positive, because the reason says if it goes
   * in or out; only an `adjustment` or a `count` may be negative.
   */
  quantity: string;
  /** Soles without IGV. By default, the last cost of the product; null when nobody knows it. */
  unitCost?: string | null;
}

/** Stock that went below zero, for the warning the user sees. */
export interface StockShortage {
  productId: string;
  warehouseId: string;
  balance: string;
}

export interface StockResult {
  movements: StockMovementRow[];
  shortages: StockShortage[];
}

/** `occurredAt` of a document typed later: the start of the Lima day it says, or now if it was today. */
export const goodsMovedOn = (day: string) =>
  day === toLimaDateString(new Date()) ? undefined : limaDayRange(day, day).start;

const DIRECTION: Record<schema.StockReason, 1 | -1 | null> = {
  purchase: 1,
  sale_return: 1,
  transfer_in: 1,
  sale: -1,
  purchase_return: -1,
  transfer_out: -1,
  adjustment: null,
  count: null,
};

const ALREADY_MOVED = "Este documento ya movió el stock.";
const ALREADY_REVERSED = "El stock de este documento ya se devolvió.";
const onConflict = conflicts({
  stock_movement_source_idx: ALREADY_MOVED,
  stock_movement_reverses_idx: ALREADY_REVERSED,
});

/** Rows per query, far from the 65,535 parameters Postgres accepts: a count can have thousands of lines. */
const CHUNK = 1000;
function* chunks<T>(rows: readonly T[]): Generator<T[]> {
  for (let i = 0; i < rows.length; i += CHUNK) yield rows.slice(i, i + CHUNK);
}

const keyOf = ({ productId, warehouseId }: { productId: string; warehouseId: string }) => `${productId} ${warehouseId}`;

function signed({ reason, quantity }: Pick<StockLine, "reason" | "quantity">): Decimal {
  const value = decimal(quantity);
  const direction = DIRECTION[reason];
  // What users type was checked before: these are mistakes in the code that calls.
  if (value.eq("0") || !value.eq(toQuantity(value))) throw new Error(`Bad stock quantity: ${quantity}`);
  if (direction && value.lt("0")) throw new Error(`The quantity of a ${reason} must be positive`);
  return direction === -1 ? value.times("-1") : value;
}

const momentOf = ({ occurredAt }: StockSource, productId: string) =>
  typeof occurredAt === "function" ? occurredAt(productId) : occurredAt;

/** Always in the same order, each one after its branch, like `updateBranch` and `updateWarehouse`. */
async function holdWarehouses(
  hold: Hold,
  ids: readonly string[],
  includeInactive: boolean,
): Promise<Map<string, string>> {
  const { tx, tenantId } = hold;
  const wanted = [...new Set(ids)];
  const found = await tx
    .select({ id: warehouse.id })
    .from(warehouse)
    .where(and(eq(warehouse.tenantId, tenantId), inArray(warehouse.id, wanted)))
    .orderBy(asc(warehouse.branchId), asc(warehouse.id));
  if (found.length !== wanted.length) fail(404, "Almacén no encontrado.");
  const names = new Map<string, string>();
  for (const { id } of found) names.set(id, (await holdActiveWarehouse(hold, id, { includeInactive })).name);
  return names;
}

/** Locks the balances, creating the ones that do not exist yet, in product and warehouse order. */
async function lockBalances({ tx, tenantId }: Hold, wanted: Pick<StockLine, "productId" | "warehouseId">[]) {
  const unique = [...new Map(wanted.map((row) => [keyOf(row), row])).values()].sort((a, b) =>
    keyOf(a) < keyOf(b) ? -1 : 1,
  );
  const balances = new Map<string, typeof stockBalance.$inferSelect>();
  for (const part of chunks(unique)) {
    await tx
      .insert(stockBalance)
      .values(part.map(({ productId, warehouseId }) => ({ tenantId, productId, warehouseId })))
      .onConflictDoNothing();
  }
  for (const part of chunks(unique)) {
    const [first] = part;
    const sameWarehouse = first && part.every((row) => row.warehouseId === first.warehouseId);
    const pairs = part.map(({ productId, warehouseId }) => sql`(${productId}::uuid, ${warehouseId}::uuid)`);
    // A count has thousands, and Postgres takes much longer to find so many pairs.
    const these = sameWarehouse
      ? and(
          eq(stockBalance.warehouseId, first.warehouseId),
          inArray(
            stockBalance.productId,
            part.map((row) => row.productId),
          ),
        )
      : sql`(${stockBalance.productId}, ${stockBalance.warehouseId}) in (${sql.join(pairs, sql`, `)})`;
    const rows = await tx
      .select()
      .from(stockBalance)
      .where(and(eq(stockBalance.tenantId, tenantId), these))
      .orderBy(asc(stockBalance.productId), asc(stockBalance.warehouseId))
      .for("no key update");
    for (const row of rows) balances.set(keyOf(row), row);
  }
  return balances;
}

type Entry = Pick<
  StockMovementRow,
  "productId" | "warehouseId" | "reason" | "sourceLine" | "unitCost" | "unitName" | "unitSunatCode"
> & { quantity: Decimal; occurredAt?: Date; reversesId?: string };

/**
 * The first applied count that already included what an entry moved: the goods were, or were no longer, on the shelf.
 * Needs the balances locked, so that no count is being applied meanwhile.
 */
async function alreadyCounted({ tx, tenantId }: Hold, entries: Entry[]) {
  const late = entries.flatMap(({ occurredAt, productId }) => (occurredAt ? [{ occurredAt, productId }] : []));
  if (late.length === 0) return () => undefined;
  const since = new Date(Math.min(...late.map(({ occurredAt }) => occurredAt.getTime())));
  const counts: { countId: string; line: string; productId: string; warehouseId: string; countedAt: Date }[] = [];
  for (const part of chunks([...new Set(late.map((entry) => entry.productId))])) {
    const rows = await tx
      .select({
        line: stockCountLine.id,
        countId: stockCountLine.countId,
        productId: stockCountLine.productId,
        warehouseId: stockCountLine.warehouseId,
        countedAt: stockCountLine.countedAt,
      })
      .from(stockCountLine)
      .where(
        and(
          eq(stockCountLine.tenantId, tenantId),
          inArray(stockCountLine.productId, part),
          // Only applied ones have it.
          isNotNull(stockCountLine.expectedQuantity),
          gte(stockCountLine.countedAt, since),
        ),
      )
      .orderBy(asc(stockCountLine.countedAt), asc(stockCountLine.id));
    counts.push(...rows);
  }
  return (entry: Entry) =>
    counts.find((row) => keyOf(row) === keyOf(entry) && entry.occurredAt && row.countedAt >= entry.occurredAt);
}

/** Saves the movements and the balances they leave. Everything must be locked, the balances included. */
async function save(
  hold: Hold,
  source: StockSource,
  entries: Entry[],
  balances: Awaited<ReturnType<typeof lockBalances>>,
  onShortage?: (entry: Entry, before: Decimal, wanted: Decimal) => Promise<void>,
): Promise<StockResult> {
  const { tx, tenantId, userId } = hold;
  const changed = new Map<string, { before: Decimal; quantity: Decimal; sequence: number; entry: Entry }>();
  const values: (Omit<typeof stockMovement.$inferInsert, "createdAt"> & { createdAt: SQL })[] = [];
  const now = new Date();
  const countOf = await alreadyCounted(hold, entries);
  const add = (entry: Entry, more: Partial<Omit<typeof stockMovement.$inferInsert, "createdAt">> = {}) => {
    const key = keyOf(entry);
    const saved = balances.get(key);
    if (!saved) throw new Error("A stock balance was not locked");
    const before = decimal(saved.quantity);
    const current = changed.get(key) ?? { quantity: before, sequence: saved.lastSequence };
    const quantity = current.quantity.plus(entry.quantity);
    const sequence = current.sequence + 1;
    changed.set(key, { before, quantity, sequence, entry });
    values.push({
      ...entry,
      tenantId,
      sequence,
      quantity: toQuantity(entry.quantity),
      balance: toQuantity(quantity),
      sourceType: source.type,
      sourceId: source.id,
      occurredAt: entry.occurredAt ?? now,
      // Not when the transaction began, but now that the balances are locked: in the order they changed.
      createdAt: sql`clock_timestamp()`,
      userId,
      ...more,
    });
  };
  for (const entry of entries) {
    const count = countOf(entry);
    const id = newId();
    add(entry, { id });
    if (!count) continue;
    // The count took these goods for a difference: now that they are known, it was that much smaller.
    add(
      { ...entry, reason: "count", quantity: entry.quantity.times("-1"), reversesId: undefined },
      { sourceType: "stock_count", sourceId: count.countId, sourceLine: `${count.line}/${id}`, occurredAt: now },
    );
  }
  // What the whole document leaves, whatever the order of its lines.
  const short = [...changed.values()].filter(({ before, quantity }) => quantity.lt("0") && quantity.lt(before));
  for (const { entry, before, quantity } of short) await onShortage?.(entry, before, before.minus(quantity));

  const movements: StockMovementRow[] = [];
  for (const part of chunks(values)) {
    movements.push(...(await tx.insert(stockMovement).values(part).returning().catch(onConflict)));
  }
  const totals = [...changed.values()].map(({ entry: { productId, warehouseId }, quantity, sequence }) => ({
    tenantId,
    productId,
    warehouseId,
    quantity: toQuantity(quantity),
    lastSequence: sequence,
  }));
  for (const part of chunks(totals)) {
    await tx
      .insert(stockBalance)
      .values(part)
      .onConflictDoUpdate({
        target: [stockBalance.tenantId, stockBalance.productId, stockBalance.warehouseId],
        set: { quantity: sql`excluded.quantity`, lastSequence: sql`excluded.last_sequence`, updatedAt: new Date() },
      });
  }
  const shortages = short.map(({ entry: { productId, warehouseId }, quantity }) => ({
    productId,
    warehouseId,
    balance: toQuantity(quantity),
  }));
  return { movements, shortages };
}

/** Locks what `moveStock` will, for who must read the balances before saying how much moves. */
export async function holdStock(hold: Hold, wanted: Pick<StockLine, "productId" | "warehouseId">[]) {
  const ids = (key: "productId" | "warehouseId") => wanted.map((row) => row[key]);
  await holdProducts(hold.tx, hold.tenantId, ids("productId"), { includeInactive: true });
  await holdWarehouses(hold, ids("warehouseId"), false);
  const balances = await lockBalances(hold, wanted);
  return (row: Pick<StockLine, "productId" | "warehouseId">) => balances.get(keyOf(row))?.quantity ?? "0";
}

/**
 * The counts of each product there between two moments that still decide its balance, oldest first: the last one that
 * was applied, and the open one, which may be cancelled.
 */
async function countsBetween(
  { tx, tenantId }: Hold,
  { warehouseId, productIds, since, until }: { warehouseId: string; productIds: string[]; since: Date; until: Date },
) {
  const rows = await tx
    .select({
      id: stockCountLine.productId,
      code: product.code,
      name: stockCountLine.productName,
      countNumber: stockCount.number,
      status: stockCount.status,
      countedAt: sql<Date>`${stockCountLine.countedAt}`.mapWith(stockCountLine.countedAt),
    })
    .from(stockCountLine)
    .innerJoin(stockCount, and(eq(stockCount.tenantId, tenantId), eq(stockCount.id, stockCountLine.countId)))
    .innerJoin(product, and(eq(product.tenantId, tenantId), eq(product.id, stockCountLine.productId)))
    .where(
      and(
        eq(stockCountLine.tenantId, tenantId),
        eq(stockCountLine.warehouseId, warehouseId),
        inArray(stockCountLine.productId, productIds),
        isNotNull(stockCountLine.countedQuantity),
        between(stockCountLine.countedAt, since, until),
        ne(stockCount.status, "cancelled"),
      ),
    )
    .orderBy(asc(stockCountLine.countedAt));
  const applied = new Map(rows.filter(({ status }) => status === "applied").map((row) => [row.id, row]));
  return rows
    .filter((row) => row.status === "open" || applied.get(row.id) === row)
    .map(({ status: _, code, ...row }) => ({ ...row, code: paddedCode(code) }));
}

/**
 * The `occurredAt` of goods that moved at some moment between `since` and `until` (now by default) that nobody wrote
 * down. It only matters for the products someone counted in between, and only the user knows which of
 * those counts already saw it: that is `answer`. Without it, 409. Hold the products before with "no key update":
 * a count of them that is being saved would not be seen.
 */
export async function movedBetween(
  hold: Hold,
  range: { warehouseId: string; productIds: string[]; since: Date; until?: Date },
  answer: CountedAnswer,
  /** For the other products. */
  otherwise?: Date,
): Promise<(productId: string) => Date> {
  const { seenIn, countedProductIds, countsSeen } = answer;
  const now = new Date();
  const until = range.until && range.until < now ? range.until : now;
  const counts = await countsBetween(hold, { ...range, until });
  const countsOf = Map.groupBy(counts, ({ id }) => id);
  const isAnswered =
    (seenIn && countsSeen) ||
    (countedProductIds && !countedProductIds.some((id) => (countsOf.get(id)?.length ?? 0) > 1));
  const [first] = counts;
  if (first) {
    const asked = counts.map(({ countedAt, ...row }) => ({ ...row, countedAt: countedAt.toISOString() }));
    // Of the last count of each one: applying it drops the one before from the list, and changes no answer.
    const last = new Map(asked.map(({ id, countNumber, countedAt }) => [id, [id, countNumber, countedAt]]));
    const current = await sha256(JSON.stringify([...last.values()].sort()));
    const numbers = countsOf.get(first.id)?.map(({ countNumber }) => countNumber) ?? [];
    // Counted again while they were answering: the answer was about another count.
    if (!isAnswered || (countsSeen && countsSeen !== current)) {
      fail(
        409,
        numbers.length > 1
          ? `"${first.name}" se contó en los conteos ${numbers.join(" y ")} por esas fechas. Indica cuáles ya incluían este movimiento.`
          : `"${first.name}" se contó en el conteo ${first.countNumber} por esas fechas. Indica si ese conteo ya incluía este movimiento.`,
        { countsSeen: current, countedProducts: asked } satisfies CountedProducts,
      );
    }
  }
  const saw = ({ id, countNumber }: (typeof counts)[number]) =>
    seenIn
      ? seenIn.some((row) => row.productId === id && row.countNumber === countNumber)
      : countedProductIds?.includes(id);
  return (productId) => {
    const mine = countsOf.get(productId);
    if (!mine) return otherwise ?? until;
    const index = mine.findIndex(saw);
    // After the count that did not see it. Before that one, its difference would cancel it out.
    return index > 0 ? (mine[index]?.countedAt ?? until) : index === 0 ? range.since : until;
  };
}

/** What users may adjust or count: not a service nor a deleted product, unless a late sale left stock of it there. */
export async function assertHasStock(
  { tx, tenantId }: Hold,
  warehouseId: string,
  products: Awaited<ReturnType<typeof holdProducts>>,
) {
  const odd = [...products.values()].filter((row) => row.deletedAt || isServiceUnit(row.unit.sunatCode));
  if (odd.length === 0) return;
  const rows = await tx
    .select({ productId: stockBalance.productId })
    .from(stockBalance)
    .where(
      and(
        eq(stockBalance.tenantId, tenantId),
        eq(stockBalance.warehouseId, warehouseId),
        inArray(
          stockBalance.productId,
          odd.map((row) => row.id),
        ),
        ne(stockBalance.quantity, "0"),
      ),
    );
  const left = new Set(rows.map((row) => row.productId));
  const refused = odd.find((row) => !left.has(row.id));
  if (refused?.deletedAt) fail(404, PRODUCT_NOT_FOUND);
  if (refused) fail(409, `"${refused.name}" es un servicio: no tiene stock.`);
}

/** Without the zeros at the end: "3", "2.5". */
const show = (value: Decimal) => value.toFixed();

/** What the other warehouses have, also those of branches the seller cannot read: everyone may know where there is stock. */
async function stockElsewhere({ tx, tenantId }: Hold, productId: string, warehouseId: string): Promise<Decimal> {
  const rows = await tx
    .select({ quantity: stockBalance.quantity })
    .from(stockBalance)
    .innerJoin(warehouse, and(eq(warehouse.tenantId, tenantId), eq(warehouse.id, stockBalance.warehouseId)))
    .innerJoin(branch, and(eq(branch.tenantId, tenantId), eq(branch.id, warehouse.branchId)))
    .where(
      and(
        eq(stockBalance.tenantId, tenantId),
        eq(stockBalance.productId, productId),
        ne(stockBalance.warehouseId, warehouseId),
        gt(stockBalance.quantity, "0"),
        // Nothing leaves a closed one.
        eq(warehouse.active, true),
        eq(branch.active, true),
      ),
    );
  return sum(rows.map((row) => row.quantity));
}

/**
 * The only way to move stock. It writes the movements and the balances of all the lines, or fails and
 * leaves nothing. Call it once per transaction, with every line, after locking the document itself and
 * before `takeNumber`: see "Stock" in the README for the order of the locks. The caller writes the
 * audit row of its document.
 *
 * Going below zero gives a warning in `shortages`, or a 409 if the company does not allow it. Pass
 * `alreadyHappened` for goods that left before the ERP knew, such as a sale of the register: those are
 * always recorded, even if the product, the warehouse or its branch was deactivated since then.
 */
export async function moveStock(
  hold: Hold,
  source: StockSource,
  input: readonly StockLine[],
  { alreadyHappened = false }: { alreadyHappened?: boolean } = {},
): Promise<StockResult> {
  const { tx, tenantId } = hold;
  const lines = input
    // Most lines of a count have no difference.
    .filter(({ reason, quantity }) => reason !== "count" || !decimal(quantity).eq("0"))
    // As Postgres gives them back.
    .map((line) => ({
      ...line,
      productId: line.productId.toLowerCase(),
      warehouseId: line.warehouseId.toLowerCase(),
    }));
  if (lines.length === 0) return { movements: [], shortages: [] };
  const products = await holdProducts(
    tx,
    tenantId,
    lines.map((line) => line.productId),
    // Refused below, where it says why each one moves.
    { includeInactive: true },
  );
  const warehouses = await holdWarehouses(
    hold,
    lines.map((line) => line.warehouseId),
    alreadyHappened,
  );
  const balances = await lockBalances(hold, lines);
  const [settings] = await tx
    .select({ allowed: company.allowNegativeStock })
    .from(company)
    .where(eq(company.tenantId, tenantId));

  const entries = lines.map(({ line, productId, warehouseId, reason, quantity, unitCost }): Entry => {
    const row = products.get(productId);
    if (!row) throw new Error("A product was not held");
    // What is left of a deactivated one can still be returned, transferred, adjusted and counted.
    if (!alreadyHappened && (reason === "sale" || reason === "purchase")) {
      if (row.deletedAt) fail(404, "Producto no encontrado.");
      if (!row.active) fail(409, `El producto "${row.name}" está desactivado.`);
    }
    const cost = unitCost === undefined ? row.lastCostPen : unitCost;
    return {
      productId,
      warehouseId,
      reason,
      sourceLine: line,
      quantity: signed({ reason, quantity }),
      unitCost: cost === null ? null : toUnitPrice(cost),
      unitName: row.unit.name,
      unitSunatCode: row.unit.sunatCode,
      occurredAt: momentOf(source, productId),
    };
  });
  return save(hold, source, entries, balances, async ({ productId, warehouseId, reason }, before, wanted) => {
    // A count says what there is.
    if (settings?.allowed || alreadyHappened || reason === "count") return;
    const elsewhere = await stockElsewhere(hold, productId, warehouseId);
    const message = `No hay stock suficiente de "${products.get(productId)?.name}" en "${warehouses.get(warehouseId)}": hay ${show(before)} y necesitas ${show(wanted)}.`;
    fail(
      409,
      elsewhere.gt("0") ? `${message} En otros almacenes hay ${show(elsewhere)}: puedes pedir un traslado.` : message,
    );
  });
}

/**
 * Undoes what a document moved, when it is voided, or only some of its `lines`: the opposite movements, in
 * the same warehouses and with the same cost. Both stay. Lock the document first. What was already undone
 * is left alone, so a second void moves nothing: it is the document that refuses it. For `lines` already
 * undone it answers 409. `neverMoved`: the document was a mistake and no goods come back, so who counted them after it
 * already saw the shelf without it. It knows nothing of returns made with another document: see "Stock" in the README. It may leave stock below zero, which it says in
 * `shortages`: a voided purchase that was already sold.
 */
export async function reverseStock(
  hold: Hold,
  source: StockSource,
  lines?: readonly string[],
  { neverMoved = false }: { neverMoved?: boolean } = {},
): Promise<StockResult> {
  const { tx, tenantId } = hold;
  const originals = await tx
    .select()
    .from(stockMovement)
    .where(
      and(
        eq(stockMovement.tenantId, tenantId),
        eq(stockMovement.sourceType, source.type),
        eq(stockMovement.sourceId, source.id),
        isNull(stockMovement.reversesId),
        lines && inArray(stockMovement.sourceLine, [...lines]),
      ),
    )
    .orderBy(asc(stockMovement.productId), asc(stockMovement.warehouseId), asc(stockMovement.sequence));
  if (originals.length === 0) return { movements: [], shortages: [] };
  await holdProducts(
    tx,
    tenantId,
    originals.map((row) => row.productId),
    // With `neverMoved` it looks for counts below: one that is being saved would not be seen.
    { includeInactive: true, lock: neverMoved ? "no key update" : "share" },
  );
  await holdWarehouses(
    hold,
    originals.map((row) => row.warehouseId),
    true,
  );
  const balances = await lockBalances(hold, originals);
  // Read after the locks: another request may have undone them while this one waited.
  const undone: { id: string | null }[] = [];
  for (const part of chunks(originals.map((row) => row.id))) {
    undone.push(
      ...(await tx
        .select({ id: stockMovement.reversesId })
        .from(stockMovement)
        .where(and(eq(stockMovement.tenantId, tenantId), inArray(stockMovement.reversesId, part)))),
    );
  }
  const done = new Set(undone.map((row) => row.id));
  const pending = originals.filter((row) => !done.has(row.id));
  if (lines && pending.length === 0) fail(409, ALREADY_REVERSED);
  /** When the mistake entered the stock, if someone counted the product since then. */
  const mistakes = new Map<string, Date>();
  if (neverMoved) {
    for (const { id, productId, warehouseId, occurredAt, createdAt } of pending) {
      const since = new Date(Math.min(occurredAt.getTime(), createdAt.getTime()));
      const counts = await countsBetween(hold, { warehouseId, productIds: [productId], since, until: new Date() });
      if (counts.length > 0) mistakes.set(id, since);
    }
  }
  const entries = pending.map(
    ({ id, productId, warehouseId, reason, sourceLine, quantity, unitCost, unitName, unitSunatCode }): Entry => ({
      occurredAt: mistakes.get(id) ?? momentOf(source, productId),
      productId,
      warehouseId,
      reason,
      sourceLine,
      quantity: decimal(quantity).times("-1"),
      unitCost,
      unitName,
      unitSunatCode,
      reversesId: id,
    }),
  );
  return save(hold, source, entries, balances);
}
