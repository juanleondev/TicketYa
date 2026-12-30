import type { Transaction } from "@ticketya/erp-db";
import { sql } from "drizzle-orm";
import { getTableConfig, type PgColumn, type PgTable } from "drizzle-orm/pg-core";

/**
 * Whether any row points to this one, deleted rows included. It reads the foreign keys from the
 * database, so tables added later count without touching the callers. A soft delete does not
 * trigger foreign keys: check this before one.
 *
 * It locks the row against new references until the transaction ends. Whoever adds one must read
 * the parent with `lockRow` in its own transaction, or it could point to a row just deleted.
 */
export async function isReferenced<T extends PgTable & { id: PgColumn; tenantId: PgColumn }>(
  tx: Transaction,
  table: T,
  tenantId: string,
  id: string,
  { except = [] }: { except?: PgTable[] } = {},
): Promise<boolean> {
  await tx.execute(
    sql`select 1 from ${table} where ${table.tenantId} = ${tenantId} and ${table.id} = ${id} for update`,
  );
  const ignored = new Set(except.map((child) => getTableConfig(child).name));
  const { rows } = await tx.execute<{ name: string; child: string; column: string }>(sql`
    select c.relname as name, c.oid::regclass::text as child, quote_ident(a.attname) as column
    from pg_constraint k
    join pg_class c on c.oid = k.conrelid
    join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any(k.conkey) and (a.attname <> 'tenant_id' or cardinality(k.conkey) = 1)
    where k.contype = 'f' and k.confrelid = ${getTableConfig(table).name}::regclass`);
  for (const { name, child, column } of rows) {
    if (ignored.has(name)) continue;
    // Both names come quoted from the catalog.
    const found = await tx.execute(
      sql`select 1 from ${sql.raw(child)} where tenant_id = ${tenantId} and ${sql.raw(column)} = ${column === "tenant_id" ? tenantId : id} limit 1`,
    );
    if (found.rows.length > 0) return true;
  }
  return false;
}
