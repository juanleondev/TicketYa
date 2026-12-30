import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { and, asc, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { conflicts, fail } from "../lib/errors";
import { lockRow } from "../lib/transaction";
import type { Write } from "../lib/write";
import type { BranchResponse, CreateBranchRequest, UpdateBranchRequest } from "../schemas/branches";
import { addDefaultSeries } from "./document-series";
import { addWarehouse, assertWarehouseCanClose, WAREHOUSE_NOT_FOUND } from "./warehouses";

const { branch, company, despatchGuide, salesDocument, salesVoid, warehouse } = schema;
type Branch = typeof branch.$inferSelect;

export const BRANCH_NOT_FOUND = "Sucursal no encontrada.";

const onConflict = conflicts({
  branch_name_idx: "Ya tienes una sucursal con ese nombre.",
  branch_establishment_idx: "Otra sucursal ya usa ese código de establecimiento.",
  branch_store_idx: "Esa tienda de TicketYa ya está enlazada a otra sucursal.",
});

/** Says in Spanish why the branch cannot be deactivated yet, or null. */
export type BranchBlocker = (tx: Transaction, tenantId: string, branchId: string) => Promise<string | null>;

/**
 * What keeps a branch open, such as pending documents. The area that owns the data adds its check
 * here, or to `warehouseBlockers` for what is kept per warehouse. They run with the branch locked, so whatever creates such data must call
 * `holdActiveBranch` first; otherwise it could slip in between the check and the change.
 */
export const branchBlockers: BranchBlocker[] = [
  async (tx, tenantId, id) => {
    const unresolved = await tx.$count(
      salesDocument,
      and(
        eq(salesDocument.tenantId, tenantId),
        eq(salesDocument.branchId, id),
        inArray(salesDocument.status, schema.UNRESOLVED_STATUSES),
      ),
    );
    return unresolved > 0
      ? "Esta sucursal tiene comprobantes que SUNAT todavía no aceptó. Resuélvelos antes de desactivarla."
      : null;
  },
  async (tx, tenantId, id) => {
    const [open] = await tx
      .select({ id: salesVoid.id })
      .from(salesVoid)
      .innerJoin(
        salesDocument,
        and(eq(salesDocument.tenantId, salesVoid.tenantId), eq(salesDocument.id, salesVoid.documentId)),
      )
      .where(
        and(
          eq(salesVoid.tenantId, tenantId),
          eq(salesDocument.branchId, id),
          notInArray(salesVoid.status, ["done", ...schema.FAILED_VOID_STATUSES]),
        ),
      )
      .limit(1);
    return open
      ? "Esta sucursal tiene anulaciones que SUNAT todavía no confirmó. Resuélvelas antes de desactivarla."
      : null;
  },
  async (tx, tenantId, id) => {
    const unresolved = await tx.$count(
      despatchGuide,
      and(
        eq(despatchGuide.tenantId, tenantId),
        eq(despatchGuide.branchId, id),
        inArray(despatchGuide.status, schema.UNRESOLVED_STATUSES),
      ),
    );
    return unresolved > 0
      ? "Esta sucursal tiene guías de remisión que SUNAT todavía no aceptó. Resuélvelas antes de desactivarla."
      : null;
  },
];

function toResponse(row: Branch): BranchResponse["branch"] {
  const { id, name, establishmentCode, address, ubigeo, phone, storeId, active } = row;
  return { id, name, establishmentCode, address, ubigeo, phone, storeId, active };
}

const mine = (tenantId: string) => and(eq(branch.tenantId, tenantId), isNull(branch.deletedAt));

export async function listBranches(db: Database, tenantId: string, includeInactive: boolean) {
  const rows = await db
    .select()
    .from(branch)
    .where(and(mine(tenantId), includeInactive ? undefined : eq(branch.active, true)))
    .orderBy(asc(branch.establishmentCode));
  return rows.map(toResponse);
}

export async function getBranch(db: Database, tenantId: string, id: string) {
  const [row] = await db
    .select()
    .from(branch)
    .where(and(mine(tenantId), eq(branch.id, id)));
  return toResponse(row ?? fail(404, BRANCH_NOT_FOUND));
}

type Hold = Pick<Write, "tx" | "tenantId" | "branches">;

/** For what already happened, such as a sale made offline or the void of an old one: a closed branch takes it. */
interface HoldOptions {
  includeInactive?: boolean;
}

/**
 * Before saving anything in a branch: checks that the user may write there and keeps the branch active
 * until the transaction ends. Others can hold it at the same time.
 */
export async function holdActiveBranch(
  { tx, tenantId, branches }: Hold,
  id: string,
  { includeInactive = false }: HoldOptions = {},
): Promise<Branch> {
  branches.assertCanWrite(id);
  const [row] = await tx
    .select()
    .from(branch)
    .where(and(mine(tenantId), eq(branch.id, id)))
    .for("share");
  if (!row) fail(404, BRANCH_NOT_FOUND);
  if (!row.active && !includeInactive) fail(409, `La sucursal "${row.name}" está desactivada.`);
  return row;
}

/** The same for a warehouse, and its branch: call it before moving stock. */
export async function holdActiveWarehouse(hold: Hold, id: string, options: HoldOptions = {}) {
  const { tx, tenantId } = hold;
  const condition = and(eq(warehouse.tenantId, tenantId), eq(warehouse.id, id), isNull(warehouse.deletedAt));
  // Its branch never changes. It is locked first, in the same order as `updateWarehouse`.
  const [found] = await tx.select({ branchId: warehouse.branchId }).from(warehouse).where(condition);
  if (!found) fail(404, WAREHOUSE_NOT_FOUND);
  await holdActiveBranch(hold, found.branchId, options);
  const [row] = await tx.select().from(warehouse).where(condition).for("share");
  if (!row) fail(404, WAREHOUSE_NOT_FOUND);
  if (!row.active && !options.includeInactive) fail(409, `El almacén "${row.name}" está desactivado.`);
  return row;
}

/** A branch with what it needs to work: its default warehouse and its series. */
export async function createBranch(w: Write, input: CreateBranchRequest) {
  const { tx, tenantId, audit } = w;
  // Locked, so that two new branches do not choose the same series.
  const [owner] = await tx.select().from(company).where(eq(company.tenantId, tenantId)).for("no key update");
  if (!owner) fail(409, "Primero registra los datos de tu empresa.");
  const [row] = await tx
    .insert(branch)
    .values({ ...input, tenantId })
    .returning()
    .catch(onConflict);
  if (!row) throw new Error("The branch was not inserted");
  await audit({ action: "branch.created", entity: "branch", entityId: row.id, after: row });
  await addWarehouse(w, { branchId: row.id, name: "Almacén principal", isDefault: true });
  await addDefaultSeries(w, row.id);
  return toResponse(row);
}

export async function updateBranch({ tx, tenantId, audit }: Write, id: string, input: UpdateBranchRequest) {
  if (input.active === false) {
    // All of them, so that two requests cannot deactivate the last two at once.
    const all = await tx.select().from(branch).where(mine(tenantId)).orderBy(branch.id).for("no key update");
    const target = all.find((row) => row.id === id) ?? fail(404, BRANCH_NOT_FOUND);
    if (target.active) {
      if (!all.some((row) => row.active && row.id !== id)) {
        fail(409, "Es tu única sucursal activa. Agrega o reactiva otra antes de desactivarla.");
      }
      for (const blocker of branchBlockers) {
        const reason = await blocker(tx, tenantId, id);
        if (reason) fail(409, reason);
      }
      const warehouses = await tx
        .select({ id: warehouse.id })
        .from(warehouse)
        .where(and(eq(warehouse.tenantId, tenantId), eq(warehouse.branchId, id), isNull(warehouse.deletedAt)));
      for (const row of warehouses) await assertWarehouseCanClose(tx, tenantId, row.id);
    }
  }
  const before = await lockRow(tx, branch, tenantId, id, BRANCH_NOT_FOUND);
  const [after] = await tx.update(branch).set(input).where(eq(branch.id, id)).returning().catch(onConflict);
  if (!after) throw new Error("The branch was not updated");
  await audit({ action: "branch.updated", entity: "branch", entityId: id, before, after });
  return toResponse(after);
}
