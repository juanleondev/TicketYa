import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { and, asc, eq, isNull } from "drizzle-orm";
import { conflicts, fail } from "../lib/errors";
import { lockRow } from "../lib/transaction";
import type { Write } from "../lib/write";
import type { BranchResponse, CreateBranchRequest, UpdateBranchRequest } from "../schemas/branches";
import { addWarehouse } from "./warehouses";

const { branch, company } = schema;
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
 * What keeps a branch open. The areas that own the data add theirs here: stock and pending
 * documents. They run with the branch locked, so whatever creates such data must call
 * `holdActiveBranch` first; otherwise it could slip in between the check and the change.
 */
export const branchBlockers: BranchBlocker[] = [];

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

/** Keeps the branch active until the transaction ends. Others can hold it at the same time. */
export async function holdActiveBranch(tx: Transaction, tenantId: string, id: string): Promise<Branch> {
  const [row] = await tx
    .select()
    .from(branch)
    .where(and(mine(tenantId), eq(branch.id, id)))
    .for("share");
  if (!row) fail(404, BRANCH_NOT_FOUND);
  if (!row.active) fail(409, `La sucursal "${row.name}" está desactivada.`);
  return row;
}

/** A branch with what it needs to work: its default warehouse. */
export async function createBranch(w: Write, input: CreateBranchRequest) {
  const { tx, tenantId, audit } = w;
  const [owner] = await tx.select().from(company).where(eq(company.tenantId, tenantId));
  if (!owner) fail(409, "Primero registra los datos de tu empresa.");
  const [row] = await tx
    .insert(branch)
    .values({ ...input, tenantId })
    .returning()
    .catch(onConflict);
  if (!row) throw new Error("The branch was not inserted");
  await audit({ action: "branch.created", entity: "branch", entityId: row.id, after: row });
  await addWarehouse(w, { branchId: row.id, name: "Almacén principal", isDefault: true });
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
    }
  }
  const before = await lockRow(tx, branch, tenantId, id, BRANCH_NOT_FOUND);
  const [after] = await tx.update(branch).set(input).where(eq(branch.id, id)).returning().catch(onConflict);
  if (!after) throw new Error("The branch was not updated");
  await audit({ action: "branch.updated", entity: "branch", entityId: id, before, after });
  return toResponse(after);
}
