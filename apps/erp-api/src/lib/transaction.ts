import type { Database, Transaction } from "@ticketya/erp-db";
import { and, inArray, isNull, type SQL, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { BUSY_CODES, fail, postgresError } from "./errors";

const ATTEMPTS = 3;

/**
 * Runs `run` in one transaction: all of it is saved, or nothing when it throws. After a deadlock
 * it starts again, so `run` must only touch the database (no fetch, no queue messages).
 *
 * Everything that changes stock, numbering or balances goes through here and reads what it is
 * about to change with `lockRow` or `lockRows`.
 */
export async function inTransaction<T>(db: Database, run: (tx: Transaction) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        // Waiting longer than this for another transaction answers 409 instead of hanging.
        await tx.execute(sql`set local lock_timeout = '5s'`);
        await tx.execute(sql`set local idle_in_transaction_session_timeout = '30s'`);
        const result = await run(tx);
        // If `run` swallowed a failed query, Postgres already gave up on the transaction and turns
        // the commit into a rollback without an error. This query fails instead.
        await tx.execute(sql`select 1`);
        return result;
      });
    } catch (error) {
      const code = postgresError(error)?.code ?? "";
      // A lock timeout already waited; only the others are worth another try.
      if (attempt === ATTEMPTS || code === "55P03" || !BUSY_CODES.has(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 50 * attempt));
    }
  }
}

/** For an answer read with several queries that must agree: all of them see the same moment. */
export const inSnapshot = <T>(db: Database, run: (tx: Transaction) => Promise<T>): Promise<T> =>
  db.transaction(run, { isolationLevel: "repeatable read", accessMode: "read only" });

type Lockable = PgTable & { id: PgColumn; tenantId: PgColumn; deletedAt?: PgColumn };

/**
 * Reads rows and locks them until the transaction ends: others wait to change them. Always in id
 * order, so two transactions with the same rows cannot block each other. Fails with 404 when one
 * is missing, deleted or of another tenant.
 */
export async function lockRows<T extends Lockable>(
  tx: Transaction,
  table: T,
  tenantId: string,
  ids: readonly string[],
  notFound = "Recurso no encontrado.",
): Promise<T["$inferSelect"][]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const conditions: (SQL | undefined)[] = [sql`${table.tenantId} = ${tenantId}`, inArray(table.id, unique)];
  if (table.deletedAt) conditions.push(isNull(table.deletedAt));
  const rows = await tx
    .select()
    .from(table as PgTable)
    .where(and(...conditions))
    .orderBy(table.id)
    // Not `update`: that would also block inserts of rows that reference these.
    .for("no key update");
  if (rows.length !== unique.length) fail(404, notFound);
  return rows as T["$inferSelect"][];
}

export async function lockRow<T extends Lockable>(
  tx: Transaction,
  table: T,
  tenantId: string,
  id: string,
  notFound?: string,
): Promise<T["$inferSelect"]> {
  const [row] = await lockRows(tx, table, tenantId, [id], notFound);
  return row as T["$inferSelect"];
}
