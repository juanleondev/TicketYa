import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { and, asc, desc, eq, isNull, ne, or } from "drizzle-orm";
import { conflicts, fail } from "../lib/errors";
import { lockRow } from "../lib/transaction";
import type { Write } from "../lib/write";
import type { BranchListQuery } from "../schemas/fields";
import type { CreateWarehouseRequest, UpdateWarehouseRequest, WarehouseResponse } from "../schemas/warehouses";

const { branch, stockBalance, stockCount, stockTransfer, warehouse } = schema;
type Warehouse = typeof warehouse.$inferSelect;

export const WAREHOUSE_NOT_FOUND = "Almacén no encontrado.";

const onConflict = conflicts({ warehouse_name_idx: "Esta sucursal ya tiene un almacén con ese nombre." });

/**
 * Says in Spanish why the warehouse cannot be deactivated yet, or null. They also run for every
 * warehouse of a branch that is being deactivated. See `branchBlockers`.
 */
export type WarehouseBlocker = (tx: Transaction, tenantId: string, warehouseId: string) => Promise<string | null>;
export const warehouseBlockers: WarehouseBlocker[] = [
  async (tx, tenantId, id) => {
    const [found] = await tx
      .select({ name: warehouse.name, active: warehouse.active })
      .from(stockBalance)
      .innerJoin(warehouse, and(eq(warehouse.tenantId, tenantId), eq(warehouse.id, stockBalance.warehouseId)))
      .where(and(eq(stockBalance.tenantId, tenantId), eq(warehouse.id, id), ne(stockBalance.quantity, "0")))
      .limit(1);
    if (!found) return null;
    const { name, active } = found;
    return active
      ? `El almacén "${name}" todavía tiene stock. Trasládalo o ajústalo a cero antes de desactivarlo.`
      : // A void or a late sale moved its stock after it was closed.
        `El almacén "${name}" está desactivado y todavía tiene stock. Reactívalo y déjalo en cero primero.`;
  },
  async (tx, tenantId, id) => {
    const [found] = await tx
      .select({ number: stockTransfer.number })
      .from(stockTransfer)
      .where(
        and(
          eq(stockTransfer.tenantId, tenantId),
          eq(stockTransfer.status, "sent"),
          or(eq(stockTransfer.fromWarehouseId, id), eq(stockTransfer.toWarehouseId, id)),
        ),
      )
      .limit(1);
    return found ? `El traslado ${found.number} sigue en camino. Recíbelo o anúlalo primero.` : null;
  },
  async (tx, tenantId, id) => {
    const [found] = await tx
      .select({ number: stockCount.number })
      .from(stockCount)
      .where(and(eq(stockCount.tenantId, tenantId), eq(stockCount.warehouseId, id), eq(stockCount.status, "open")))
      .limit(1);
    return found ? `El conteo ${found.number} sigue abierto. Aplícalo o anúlalo primero.` : null;
  },
];

export async function assertWarehouseCanClose(tx: Transaction, tenantId: string, id: string) {
  for (const blocker of warehouseBlockers) {
    const reason = await blocker(tx, tenantId, id);
    if (reason) fail(409, reason);
  }
}

function toResponse({ id, branchId, name, isDefault, active }: Warehouse): WarehouseResponse["warehouse"] {
  return { id, branchId, name, isDefault, active };
}

/** The default of each branch first. The active ones leave out those of an inactive branch. */
export async function listWarehouses(db: Database, tenantId: string, query: BranchListQuery) {
  const onlyActive = query.includeInactive === "false";
  const rows = await db
    .select({ warehouse })
    .from(warehouse)
    .innerJoin(branch, and(eq(branch.tenantId, warehouse.tenantId), eq(branch.id, warehouse.branchId)))
    .where(
      and(
        eq(warehouse.tenantId, tenantId),
        isNull(warehouse.deletedAt),
        query.branchId ? eq(warehouse.branchId, query.branchId) : undefined,
        onlyActive ? and(eq(warehouse.active, true), eq(branch.active, true)) : undefined,
      ),
    )
    .orderBy(asc(branch.establishmentCode), desc(warehouse.isDefault), asc(warehouse.name));
  return rows.map((row) => toResponse(row.warehouse));
}

/** Inserts it without checking the branch: use `createWarehouse` for what a user sends. */
export async function addWarehouse(
  { tx, tenantId, audit }: Write,
  input: CreateWarehouseRequest & { isDefault?: boolean },
) {
  const [row] = await tx
    .insert(warehouse)
    .values({ ...input, tenantId })
    .returning()
    .catch(onConflict);
  if (!row) throw new Error("The warehouse was not inserted");
  await audit({ action: "warehouse.created", entity: "warehouse", entityId: row.id, after: row });
  return toResponse(row);
}

export async function createWarehouse(w: Write, input: CreateWarehouseRequest) {
  const { active, name } = await lockRow(w.tx, branch, w.tenantId, input.branchId, "Sucursal no encontrada.");
  if (!active) fail(409, `La sucursal "${name}" está desactivada.`);
  return addWarehouse(w, input);
}

export async function updateWarehouse({ tx, tenantId, audit }: Write, id: string, input: UpdateWarehouseRequest) {
  const [found] = await tx
    .select({ branchId: warehouse.branchId })
    .from(warehouse)
    .where(and(eq(warehouse.tenantId, tenantId), eq(warehouse.id, id)));
  if (!found) fail(404, WAREHOUSE_NOT_FOUND);
  // The branch first: its default changes in two rows, and only one request at a time may do it.
  await lockRow(tx, branch, tenantId, found.branchId);
  const before = await lockRow(tx, warehouse, tenantId, id, WAREHOUSE_NOT_FOUND);

  const active = input.active ?? before.active;
  if (!active && !before.isDefault && input.isDefault) fail(409, "Un almacén desactivado no puede ser el principal.");
  if (!active && before.isDefault) {
    fail(409, "Es el almacén principal de la sucursal. Elige otro como principal primero.");
  }
  if (!active && before.active) await assertWarehouseCanClose(tx, tenantId, id);
  if (input.isDefault && !before.isDefault) {
    const [previous] = await tx
      .select()
      .from(warehouse)
      .where(
        and(
          eq(warehouse.tenantId, tenantId),
          eq(warehouse.branchId, found.branchId),
          eq(warehouse.isDefault, true),
          isNull(warehouse.deletedAt),
        ),
      );
    if (previous) {
      const [changed] = await tx
        .update(warehouse)
        .set({ isDefault: false })
        .where(eq(warehouse.id, previous.id))
        .returning();
      await audit({
        action: "warehouse.updated",
        entity: "warehouse",
        entityId: previous.id,
        before: previous,
        after: changed,
      });
    }
  }
  const [after] = await tx.update(warehouse).set(input).where(eq(warehouse.id, id)).returning().catch(onConflict);
  if (!after) throw new Error("The warehouse was not updated");
  await audit({ action: "warehouse.updated", entity: "warehouse", entityId: id, before, after });
  return toResponse(after);
}
