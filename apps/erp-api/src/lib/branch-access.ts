import type { Column, SQL } from "drizzle-orm";
import { eq, inArray } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { fail } from "./errors";
import type { Branches, BranchScope } from "./session";
import { lockRow } from "./transaction";
import type { Write } from "./write";

const includes = (branches: Branches, id: string) => branches === "all" || branches.includes(id.toLowerCase());

/**
 * The branches of whoever makes the request: `c.get("branches")` in a route, `w.branches` in a write.
 * Everything kept per branch goes through one of its methods, or through `lockBranchRow`,
 * `holdActiveBranch` or `holdActiveWarehouse`, which call them. See "Branches" in the README.
 */
export class BranchAccess {
  readonly scope: BranchScope;
  #required = false;
  #checked = false;

  constructor(scope: BranchScope) {
    this.scope = scope;
  }

  /** For `requireBranch`: from here on, an answer that never checked a branch is a bug. */
  require(): void {
    this.#required = true;
  }

  /** Throws when the route needed to check a branch and did not. */
  assertChecked(): void {
    if (this.#required && !this.#checked) throw new Error("Branch data was used without checking the branch");
  }

  /** A repeated request gets the saved answer of the first one, which did check it. */
  markChecked(): void {
    this.#checked = true;
  }

  /**
   * Condition for every query of data kept per branch: only `branchId`, or every branch they may read.
   * With it, a row of another branch is not found, as if it did not exist.
   */
  where(column: Column, branchId?: string): SQL | undefined {
    this.#checked = true;
    const { read } = this.scope;
    if (branchId !== undefined) {
      if (!includes(read, branchId)) fail(403, "No tienes acceso a esta sucursal.");
      return eq(column, branchId);
    }
    return read === "all" ? undefined : inArray(column, read);
  }

  /**
   * For the only thing of a branch that everyone may read: how much stock it has, to ask for a transfer.
   * Never for its movements, documents or costs.
   */
  readStockOfEveryBranch(): void {
    this.#checked = true;
  }

  /**
   * Before changing anything of a branch. `notFound` is for a row they asked for by its id: it must
   * look as if it did not exist when they cannot even read it.
   */
  assertCanWrite(branchId: string, notFound?: string): void {
    this.#checked = true;
    if (!includes(this.scope.read, branchId)) {
      if (notFound) fail(404, notFound);
      fail(403, "No tienes acceso a esta sucursal.");
    }
    if (!includes(this.scope.write, branchId)) fail(403, "En esta sucursal solo puedes consultar.");
  }
}

/** For queues and scheduled jobs, which act for the whole business. Never for a request, except `services/public-documents.ts`,
 * whose token gives one document and nothing else. */
export const systemBranches = () => new BranchAccess({ read: "all", write: "all" });

type BranchTable = PgTable & { id: PgColumn; tenantId: PgColumn; branchId: PgColumn; deletedAt?: PgColumn };

/** `lockRow` for a row of a branch: 404 when it belongs to one they cannot read. */
export async function lockBranchRow<T extends BranchTable>(
  { tx, tenantId, branches }: Pick<Write, "tx" | "tenantId" | "branches">,
  table: T,
  id: string,
  notFound = "Recurso no encontrado.",
): Promise<T["$inferSelect"]> {
  const row = await lockRow(tx, table, tenantId, id, notFound);
  branches.assertCanWrite((row as { branchId: string }).branchId, notFound);
  return row;
}
