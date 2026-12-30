import { type Database, schema } from "@ticketya/erp-db";
import { decimal, toQuantity } from "@ticketya/erp-db/decimal";
import { newId } from "@ticketya/shared";
import { and, asc, desc, eq, getTableColumns, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type BranchAccess, systemBranches } from "../lib/branch-access";
import { fail } from "../lib/errors";
import { nextNumber } from "../lib/numbers";
import type { Write } from "../lib/write";
import type { DespatchGuide, TransferGuideRequest } from "../schemas/despatch-guides";
import type {
  CancelTransferRequest,
  ReceiveTransferRequest,
  SendTransferRequest,
  SendTransferResponse,
  Transfer,
  TransferDetail,
  TransferListQuery,
  TransfersResponse,
} from "../schemas/stock-transfers";
import { holdActiveWarehouse } from "./branches";
import { cancelGuideOf, lastGuideOf, saveTransferGuide } from "./despatch-guides";
import { describeLine, holdProducts, PRODUCT_NOT_FOUND, paddedCode } from "./products";
import { movedBetween, moveStock, reverseStock, type StockLine } from "./stock";
import { WAREHOUSE_NOT_FOUND } from "./warehouses";

const { branch, product, stockMovement, stockTransfer, stockTransferLine, warehouse } = schema;
type TransferRow = typeof stockTransfer.$inferSelect;
type LineRow = typeof stockTransferLine.$inferSelect & { code: number };
type Reader = Pick<Database, "select">;

const NOT_FOUND = "Traslado no encontrado.";

const [fromWarehouse, toWarehouse] = [alias(warehouse, "from_warehouse"), alias(warehouse, "to_warehouse")];
const [fromBranch, toBranch] = [alias(branch, "from_branch"), alias(branch, "to_branch")];

const selectTransfers = (db: Reader) =>
  db
    .select({
      row: stockTransfer,
      fromBranch: { id: fromBranch.id, name: fromBranch.name },
      fromWarehouse: { id: fromWarehouse.id, name: fromWarehouse.name },
      toBranch: { id: toBranch.id, name: toBranch.name },
      toWarehouse: { id: toWarehouse.id, name: toWarehouse.name },
    })
    .from(stockTransfer)
    .innerJoin(
      fromWarehouse,
      and(eq(fromWarehouse.tenantId, stockTransfer.tenantId), eq(fromWarehouse.id, stockTransfer.fromWarehouseId)),
    )
    .innerJoin(
      fromBranch,
      and(eq(fromBranch.tenantId, stockTransfer.tenantId), eq(fromBranch.id, stockTransfer.fromBranchId)),
    )
    .innerJoin(
      toWarehouse,
      and(eq(toWarehouse.tenantId, stockTransfer.tenantId), eq(toWarehouse.id, stockTransfer.toWarehouseId)),
    )
    .innerJoin(toBranch, and(eq(toBranch.tenantId, stockTransfer.tenantId), eq(toBranch.id, stockTransfer.toBranchId)));
type Joined = Awaited<ReturnType<typeof selectTransfers>>[number];

function toTransfer({ row, ...ends }: Joined): Transfer {
  const { id, number, status, note, sentBy, receivedBy, receivedNote, hasDifferences, cancelledBy, cancelReason } = row;
  return {
    id,
    number,
    status,
    from: { branch: ends.fromBranch, warehouse: ends.fromWarehouse },
    to: { branch: ends.toBranch, warehouse: ends.toWarehouse },
    note,
    sentAt: row.sentAt.toISOString(),
    sentBy,
    receivedAt: row.receivedAt?.toISOString() ?? null,
    receivedBy,
    receivedNote,
    hasDifferences,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    cancelledBy,
    cancelReason,
  };
}

/** Whoever reads one of its two branches reads it. */
function readable(branches: BranchAccess, { branchId, direction }: Pick<TransferListQuery, "branchId" | "direction">) {
  const out = branches.where(stockTransfer.fromBranchId, branchId);
  const into = branches.where(stockTransfer.toBranchId, branchId);
  if (direction) return direction === "out" ? out : into;
  return or(out, into);
}

/** The last one first. */
export async function listTransfers(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { status, withDifferences, page, pageSize, ...where }: TransferListQuery,
): Promise<TransfersResponse> {
  const condition = and(
    eq(stockTransfer.tenantId, tenantId),
    readable(branches, where),
    status ? eq(stockTransfer.status, status) : undefined,
    withDifferences === "true" ? eq(stockTransfer.hasDifferences, true) : undefined,
  );
  const [total, rows] = await Promise.all([
    db.$count(stockTransfer, condition),
    selectTransfers(db)
      .where(condition)
      .orderBy(desc(stockTransfer.number))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { page, pageSize, total, transfers: rows.map(toTransfer) };
}

export async function getTransfer(
  db: Reader,
  tenantId: string,
  branches: BranchAccess,
  id: string,
): Promise<TransferDetail> {
  const [row] = await selectTransfers(db).where(
    and(eq(stockTransfer.tenantId, tenantId), eq(stockTransfer.id, id), readable(branches, {})),
  );
  if (!row) fail(404, NOT_FOUND);
  const lines = await db
    .select({
      id: stockTransferLine.id,
      product: {
        id: product.id,
        code: product.code,
        name: stockTransferLine.productName,
        unit: stockTransferLine.unitName,
      },
      quantity: stockTransferLine.quantity,
      receivedQuantity: stockTransferLine.receivedQuantity,
    })
    .from(stockTransferLine)
    .innerJoin(product, and(eq(product.tenantId, tenantId), eq(product.id, stockTransferLine.productId)))
    .where(and(eq(stockTransferLine.tenantId, tenantId), eq(stockTransferLine.transferId, id)))
    .orderBy(asc(stockTransferLine.position));
  return {
    ...toTransfer(row),
    guide: await lastGuideOf(db, tenantId, id),
    lines: lines.map((line) => ({ ...line, product: { ...line.product, code: paddedCode(line.product.code) } })),
  };
}

/** Locks both, so that neither closes with goods on the road. Whoever sends needs no access to the other one. */
async function holdBothEnds({ tx, tenantId, branches }: Write, fromId: string, toId: string) {
  const found = await tx
    .select({ id: warehouse.id })
    .from(warehouse)
    .where(and(eq(warehouse.tenantId, tenantId), inArray(warehouse.id, [fromId, toId])))
    // The same order as `moveStock`.
    .orderBy(asc(warehouse.branchId), asc(warehouse.id));
  const held = new Map<string, typeof warehouse.$inferSelect>();
  for (const { id } of found) {
    const access = id === fromId ? branches : systemBranches();
    held.set(id, await holdActiveWarehouse({ tx, tenantId, branches: access }, id));
  }
  const [from, to] = [held.get(fromId), held.get(toId)];
  if (!from || !to) fail(404, WAREHOUSE_NOT_FOUND);
  return { from, to };
}

/** The goods leave the first warehouse. Until someone receives them they are on the road, in none. */
export async function sendTransfer(w: Write, input: SendTransferRequest): Promise<SendTransferResponse> {
  const { tx, tenantId, userId, audit } = w;
  if (input.fromWarehouseId === input.toWarehouseId) fail(400, "Elige dos almacenes distintos.");
  const products = await holdProducts(
    tx,
    tenantId,
    input.lines.map((line) => line.productId),
    // What is left of a deactivated product can still be moved.
    { includeInactive: true },
  );
  if ([...products.values()].some((row) => row.deletedAt)) fail(404, PRODUCT_NOT_FOUND);
  const { from, to } = await holdBothEnds(w, input.fromWarehouseId, input.toWarehouseId);

  const id = newId();
  const sentAt = new Date();
  const numbered = input.lines.map((line, index) => {
    const row = products.get(line.productId) ?? fail(404, PRODUCT_NOT_FOUND);
    return { ...line, position: index + 1, productName: row.name, unitName: row.unit.name, code: row.code };
  });
  const { shortages } = await moveStock(
    w,
    { type: "transfer", id, occurredAt: sentAt },
    numbered.map(
      ({ position, productId, quantity }): StockLine => ({
        line: String(position),
        productId,
        warehouseId: from.id,
        reason: "transfer_out",
        quantity,
      }),
    ),
  );
  const [row] = await tx
    .insert(stockTransfer)
    .values({
      id,
      tenantId,
      number: await nextNumber(w, stockTransfer),
      fromWarehouseId: from.id,
      toWarehouseId: to.id,
      fromBranchId: from.branchId,
      toBranchId: to.branchId,
      note: input.note ?? null,
      sentAt,
      sentBy: userId,
    })
    .returning();
  if (!row) throw new Error("The transfer was not inserted");
  await tx.insert(stockTransferLine).values(numbered.map((line) => ({ ...line, tenantId, transferId: id })));
  await audit({
    action: "stock_transfer.sent",
    entity: "stock_transfer",
    entityId: id,
    after: { ...row, lines: numbered.map(describeLine) },
  });
  if (input.guide) await saveTransferGuide(w, row, numbered, input.guide);
  return { transfer: await getTransfer(tx, tenantId, w.branches, id), shortages };
}

/** For one that was sent without a guide, or whose guide was refused. */
export async function issueTransferGuide(w: Write, id: string, input: TransferGuideRequest): Promise<DespatchGuide> {
  const { row, lines } = await lockSent(w, id);
  w.branches.assertCanWrite(row.fromBranchId);
  return saveTransferGuide(w, row, lines, input);
}

/** Locks one that is still on the road, with its lines. It must be locked before anything else. */
async function lockSent(
  { tx, tenantId, branches }: Write,
  id: string,
): Promise<{ row: TransferRow; lines: LineRow[] }> {
  const [row] = await tx
    .select()
    .from(stockTransfer)
    .where(and(eq(stockTransfer.tenantId, tenantId), eq(stockTransfer.id, id), readable(branches, {})))
    .for("no key update");
  if (!row) fail(404, NOT_FOUND);
  if (row.status !== "sent") {
    fail(409, `El traslado ${row.number} ya fue ${row.status === "received" ? "recibido" : "anulado"}.`);
  }
  const lines = await tx
    .select({ ...getTableColumns(stockTransferLine), code: product.code })
    .from(stockTransferLine)
    .innerJoin(product, and(eq(product.tenantId, tenantId), eq(product.id, stockTransferLine.productId)))
    .where(and(eq(stockTransferLine.tenantId, tenantId), eq(stockTransferLine.transferId, id)))
    .orderBy(asc(stockTransferLine.position));
  return { row, lines };
}

const productsOf = (lines: { productId: string }[]) => lines.map((line) => line.productId);

/**
 * The goods enter the second warehouse. What was sent always enters whole, and what was missing or came in
 * excess is a separate adjustment there: a transfer alone never changes the total of the company, and the
 * difference stays in sight, in the transfer and in the history of the product.
 */
export async function receiveTransfer(w: Write, id: string, input: ReceiveTransferRequest): Promise<TransferDetail> {
  const { tx, tenantId, userId, branches, audit } = w;
  const { row: before, lines } = await lockSent(w, id);
  branches.assertCanWrite(before.toBranchId);
  const received = new Map(input.lines.map((line) => [line.id, toQuantity(line.receivedQuantity)]));
  const complete = received.size === input.lines.length && received.size === lines.length;
  if (!complete || lines.some((line) => !received.has(line.id))) {
    fail(400, "Indica cuánto llegó de cada producto del traslado.");
  }

  // With the cost they left with, even if the last cost changed on the way.
  const sent = await tx
    .select({ line: stockMovement.sourceLine, unitCost: stockMovement.unitCost })
    .from(stockMovement)
    .where(
      and(
        eq(stockMovement.tenantId, tenantId),
        eq(stockMovement.sourceType, "transfer"),
        eq(stockMovement.sourceId, id),
        eq(stockMovement.reason, "transfer_out"),
      ),
    );
  const costs = new Map(sent.map(({ line, unitCost }) => [line, unitCost]));
  const moves = lines.flatMap(({ id: lineId, position, productId, quantity }): StockLine[] => {
    const line = String(position);
    const common = { line, productId, warehouseId: before.toWarehouseId, unitCost: costs.get(line) ?? null };
    const difference = decimal(received.get(lineId) ?? "0").minus(quantity);
    return [
      { ...common, reason: "transfer_in", quantity },
      ...(difference.eq("0") ? [] : [{ ...common, reason: "adjustment" as const, quantity: toQuantity(difference) }]),
    ];
  });
  const hasDifferences = moves.length > lines.length;
  if (hasDifferences && !input.note) fail(400, "Llegó una cantidad distinta de la enviada: escribe qué pasó.");

  await holdProducts(tx, tenantId, productsOf(lines), { includeInactive: true, lock: "no key update" });
  // Of what did not arrive, nothing enters: there is nothing to ask.
  const arrived = lines.filter((line) => !decimal(received.get(line.id) ?? "0").eq("0"));
  const counted = { since: before.sentAt, warehouseId: before.toWarehouseId, productIds: productsOf(arrived) };
  const occurredAt = await movedBetween(w, counted, input);
  await moveStock(w, { type: "transfer", id, occurredAt }, moves);
  const receivedAt = new Date();
  const [row] = await tx
    .update(stockTransfer)
    .set({ status: "received", receivedAt, receivedBy: userId, receivedNote: input.note ?? null, hasDifferences })
    .where(and(eq(stockTransfer.tenantId, tenantId), eq(stockTransfer.id, id)))
    .returning();
  const pairs = [...received].map(([lineId, quantity]) => sql`(${lineId}::uuid, ${quantity}::numeric)`);
  await tx
    .update(stockTransferLine)
    .set({ receivedQuantity: sql`arrived.quantity` })
    .from(sql`(values ${sql.join(pairs, sql`, `)}) as arrived (id, quantity)`)
    .where(
      and(
        eq(stockTransferLine.tenantId, tenantId),
        eq(stockTransferLine.transferId, id),
        sql`${stockTransferLine.id} = arrived.id`,
      ),
    );
  await audit({
    action: "stock_transfer.received",
    entity: "stock_transfer",
    entityId: id,
    before: { ...before, lines: lines.map(describeLine) },
    after: { ...row, lines: lines.map((line) => describeLine({ ...line, quantity: received.get(line.id) ?? "" })) },
  });
  return getTransfer(tx, tenantId, branches, id);
}

/** It never arrived: the goods go back to where they left. After it was received, send another one back. */
export async function cancelTransfer(
  w: Write,
  id: string,
  { reason, ...answer }: CancelTransferRequest,
): Promise<TransferDetail> {
  const { tx, tenantId, userId, branches, audit } = w;
  const { row: before, lines } = await lockSent(w, id);
  branches.assertCanWrite(before.fromBranchId);
  await cancelGuideOf(w, id);
  await holdProducts(tx, tenantId, productsOf(lines), { includeInactive: true, lock: "no key update" });
  const counted = { since: before.sentAt, warehouseId: before.fromWarehouseId, productIds: productsOf(lines) };
  await reverseStock(w, { type: "transfer", id, occurredAt: await movedBetween(w, counted, answer) });
  const cancelledAt = new Date();
  const [after] = await tx
    .update(stockTransfer)
    .set({ status: "cancelled", cancelledAt, cancelledBy: userId, cancelReason: reason })
    .where(and(eq(stockTransfer.tenantId, tenantId), eq(stockTransfer.id, id)))
    .returning();
  await audit({ action: "stock_transfer.cancelled", entity: "stock_transfer", entityId: id, before, after });
  return getTransfer(tx, tenantId, branches, id);
}
