import { schema } from "@ticketya/erp-db";
import { type Decimal, decimal, sum, toQuantity, toUnitPrice } from "@ticketya/erp-db/decimal";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { conflicts, fail } from "../lib/errors";
import type { Write } from "../lib/write";
import { holdActiveWarehouse } from "./branches";
import { holdProducts } from "./products";

const { company, stockBalance, stockMovement, warehouse } = schema;
export type StockMovementRow = typeof stockMovement.$inferSelect;
type Hold = Pick<Write, "tx" | "tenantId" | "userId" | "branches">;

/** The document that moves stock. */
export interface StockSource {
  type: schema.StockSourceType;
  id: string;
  /** When the goods moved, if it was not now. */
  occurredAt?: Date;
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

/** Rows per query, far from the 65,535 parameters Postgres accepts: a count can have every product. */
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

/** Always in the same order, each one after its branch, like `updateBranch` and `updateWarehouse`. */
async function holdWarehouses(hold: Hold, ids: readonly string[]): Promise<Map<string, string>> {
  const { tx, tenantId } = hold;
  const wanted = [...new Set(ids)];
  const found = await tx
    .select({ id: warehouse.id })
    .from(warehouse)
    .where(and(eq(warehouse.tenantId, tenantId), inArray(warehouse.id, wanted)))
    .orderBy(asc(warehouse.branchId), asc(warehouse.id));
  if (found.length !== wanted.length) fail(404, "Almacén no encontrado.");
  const names = new Map<string, string>();
  for (const { id } of found) names.set(id, (await holdActiveWarehouse(hold, id)).name);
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
    const pairs = part.map(({ productId, warehouseId }) => sql`(${productId}::uuid, ${warehouseId}::uuid)`);
    const rows = await tx
      .select()
      .from(stockBalance)
      .where(
        and(
          eq(stockBalance.tenantId, tenantId),
          sql`(${stockBalance.productId}, ${stockBalance.warehouseId}) in (${sql.join(pairs, sql`, `)})`,
        ),
      )
      .orderBy(asc(stockBalance.productId), asc(stockBalance.warehouseId))
      .for("no key update");
    for (const row of rows) balances.set(keyOf(row), row);
  }
  return balances;
}

type Entry = Pick<
  StockMovementRow,
  "productId" | "warehouseId" | "reason" | "sourceLine" | "unitCost" | "unitName" | "unitSunatCode"
> & { quantity: Decimal; reversesId?: string };

/** Saves the movements and the balances they leave. Everything must be locked, the balances included. */
async function save(
  { tx, tenantId, userId }: Hold,
  source: StockSource,
  entries: Entry[],
  balances: Awaited<ReturnType<typeof lockBalances>>,
  onShortage?: (entry: Entry, before: Decimal) => Promise<void>,
): Promise<StockResult> {
  const changed = new Map<string, { quantity: Decimal; sequence: number; wentOut: boolean; entry: Entry }>();
  const values: (typeof stockMovement.$inferInsert)[] = [];
  for (const entry of entries) {
    const key = keyOf(entry);
    const saved = balances.get(key);
    if (!saved) throw new Error("A stock balance was not locked");
    const current = changed.get(key) ?? {
      quantity: decimal(saved.quantity),
      sequence: saved.lastSequence,
      wentOut: false,
    };
    const quantity = current.quantity.plus(entry.quantity);
    const wentOut = entry.quantity.lt("0");
    if (wentOut && quantity.lt("0")) await onShortage?.(entry, current.quantity);
    const sequence = current.sequence + 1;
    changed.set(key, { quantity, sequence, wentOut: current.wentOut || wentOut, entry });
    values.push({
      ...entry,
      tenantId,
      sequence,
      quantity: toQuantity(entry.quantity),
      balance: toQuantity(quantity),
      sourceType: source.type,
      sourceId: source.id,
      occurredAt: source.occurredAt ?? new Date(),
      userId,
    });
  }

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
  const shortages = [...changed.values()]
    .filter(({ quantity, wentOut }) => wentOut && quantity.lt("0"))
    .map(({ entry: { productId, warehouseId }, quantity }) => ({
      productId,
      warehouseId,
      balance: toQuantity(quantity),
    }));
  return { movements, shortages };
}

/** Without the zeros at the end: "3", "2.5". */
const show = (value: Decimal) => value.toFixed();

/** What the other warehouses of the company have, for the message to who cannot sell. */
async function stockElsewhere({ tx, tenantId }: Hold, productId: string, warehouseId: string): Promise<Decimal> {
  const rows = await tx
    .select({ id: stockBalance.warehouseId, quantity: stockBalance.quantity })
    .from(stockBalance)
    .where(and(eq(stockBalance.tenantId, tenantId), eq(stockBalance.productId, productId)));
  return sum(rows.filter((row) => row.id !== warehouseId && !row.quantity.startsWith("-")).map((row) => row.quantity));
}

/**
 * The only way to move stock. It writes the movements and the balances of all the lines, or fails and
 * leaves nothing. Call it once per transaction, with every line, after locking the document itself and
 * before `takeNumber`: see "Stock" in the README for the order of the locks. The caller writes the
 * audit row of its document.
 *
 * Going below zero gives a warning in `shortages`, or a 409 if the company does not allow it. Pass
 * `alreadyHappened` for goods that left before the ERP knew, such as a sale of the register: those are
 * always recorded, whatever happened to the product since then.
 */
export async function moveStock(
  hold: Hold,
  source: StockSource,
  lines: readonly StockLine[],
  { alreadyHappened = false }: { alreadyHappened?: boolean } = {},
): Promise<StockResult> {
  if (lines.length === 0) return { movements: [], shortages: [] };
  const { tx, tenantId } = hold;
  const products = await holdProducts(
    tx,
    tenantId,
    lines.map((line) => line.productId),
    { includeInactive: alreadyHappened },
  );
  const warehouses = await holdWarehouses(
    hold,
    lines.map((line) => line.warehouseId),
  );
  const balances = await lockBalances(hold, [...lines]);
  const [settings] = await tx
    .select({ allowed: company.allowNegativeStock })
    .from(company)
    .where(eq(company.tenantId, tenantId));

  const entries = lines.map(({ line, productId, warehouseId, reason, quantity, unitCost }): Entry => {
    const row = products.get(productId);
    if (!row) throw new Error("A product was not held");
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
    };
  });
  return save(hold, source, entries, balances, async ({ productId, warehouseId, reason, quantity }, before) => {
    // A count says what there is.
    if (settings?.allowed || alreadyHappened || reason === "count") return;
    const elsewhere = await stockElsewhere(hold, productId, warehouseId);
    const wanted = show(quantity.times("-1"));
    const message = `No hay stock suficiente de "${products.get(productId)?.name}" en "${warehouses.get(warehouseId)}": hay ${show(before)} y necesitas ${wanted}.`;
    fail(
      409,
      elsewhere.gt("0") ? `${message} En otros almacenes hay ${show(elsewhere)}: puedes pedir un traslado.` : message,
    );
  });
}

/**
 * Undoes everything a document moved, when it is voided: the opposite movements, in the same warehouses
 * and with the same cost. Both stay. Lock the document first. It answers 409 the second time, and does
 * nothing for a document that moved no stock. It may leave stock below zero, which it says in
 * `shortages`: a voided purchase that was already sold.
 */
export async function reverseStock(hold: Hold, source: StockSource): Promise<StockResult> {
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
      ),
    )
    .orderBy(asc(stockMovement.productId), asc(stockMovement.warehouseId), asc(stockMovement.sequence));
  if (originals.length === 0) return { movements: [], shortages: [] };
  await holdProducts(
    tx,
    tenantId,
    originals.map((row) => row.productId),
    { includeInactive: true },
  );
  await holdWarehouses(
    hold,
    originals.map((row) => row.warehouseId),
  );
  const balances = await lockBalances(hold, originals);
  // `stock_movement_reverses_idx` refuses the second time.
  const entries = originals.map(
    ({ id, productId, warehouseId, reason, sourceLine, quantity, unitCost, unitName, unitSunatCode }): Entry => ({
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
