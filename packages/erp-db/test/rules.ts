import type { Client } from "pg";

/** Tables that change but have no soft delete, with the reason. Everything else is an entity or a ledger. */
const NO_SOFT_DELETE: Record<string, string> = {
  despatch_guide: "never deleted: it is voided, and a trigger freezes it",
  idempotency_key: "written and completed inside one transaction, then never touched",
  receivable: "never deleted: it is settled or reversed with its document, and its payments are a ledger",
  recovered_document:
    "what TicketYa knew after restoring a backup: it only gets the document that has the number again",
  register_sale: "a sale of TicketYa: it is voided there, never deleted",
  register_sale_report: "what TicketYa has of each sale, one row for as long as the sale exists",
  sales_document: "never deleted: it is voided or credited, and a trigger freezes it",
  stock_balance: "the sum of its movements, which are a ledger",
  stock_count: "it is cancelled, never deleted: it may have moved stock",
  stock_count_line: "part of its count, and cleared by setting its quantity to null",
  stock_transfer: "it is cancelled, never deleted: it moved stock",
  stock_transfer_line: "part of its transfer, which is never deleted",
  sales_void: "never deleted: it ends as done, refused or late, and its attempts are a ledger",
  sunat_notice_count: "a count, that only grows",
  sunat_fake: "what the fake SUNAT of development, tests and previews remembers",
  sunat_pause: "it ends when someone resumes the sending, and the row stays",
};

/** Unique indexes of soft-deletable tables that also count deleted rows, because the value is never reused. */
const NEVER_REUSED = new Set(["company_tenant_key", "document_series_series_idx", "product_code_idx"]);

/** Rules every table must follow (see the README). Read from the database, so new tables are covered. */
export async function findViolations(client: Client): Promise<string[]> {
  const violations: string[] = [];

  const { rows: tables } = await client.query(`
    select c.relname as name,
      (select array_agg(a.attname::text) from pg_attribute a
        where a.attrelid = c.oid and a.attnum > 0 and a.attnotnull and not a.attisdropped) as required,
      (select array_agg(a.attname::text) from pg_attribute a
        where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as columns,
      (select coalesce(array_agg(a.attname::text), '{}') from pg_attribute a
        where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
          and a.atttypid in ('float4'::regtype, 'float8'::regtype, 'money'::regtype)) as inexact,
      -- tgtype bits: 1 row, 2 before, 8 delete, 16 update, 32 truncate. tgenabled A: always.
      (select coalesce(bit_or(t.tgtype::int), 0) from pg_trigger t join pg_proc p on p.oid = t.tgfoid
        where t.tgrelid = c.oid and p.proname = 'erp_reject_change' and t.tgenabled = 'A'
          and t.tgtype & 3 = 2 and t.tgqual is null and t.tgattr = '') as rejects
    from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    order by 1`);
  for (const table of tables) {
    const report = (problem: string) => violations.push(`${table.name}: ${problem}`);
    if ((table.rejects & 8) === 0 || (table.rejects & 32) === 0) {
      report("accepts DELETE or TRUNCATE, call erp_protect_table or erp_protect_ledger in its migration");
    }
    for (const column of ["tenant_id", "created_at", "updated_at"]) {
      if (!table.required?.includes(column)) report(`needs a not null ${column}`);
    }
    for (const column of table.inexact) report(`${column} must be numeric`);
    const softDelete = table.columns.includes("deleted_at");
    if (softDelete && !table.columns.includes("deleted_by")) report("has deleted_at but not deleted_by");
    if (!softDelete && (table.rejects & 16) === 0 && !NO_SOFT_DELETE[table.name]) {
      report("needs soft delete or erp_protect_ledger");
    }
  }

  const { rows: foreignKeys } = await client.query(`
    select k.conrelid::regclass::text as name, k.conname, k.confdeltype,
      (select array_agg(a.attname::text) from pg_attribute a
        where a.attrelid = k.conrelid and a.attnum = any(k.conkey)) as columns
    from pg_constraint k where k.contype = 'f' and k.connamespace = 'public'::regnamespace`);
  for (const key of foreignKeys) {
    if (key.confdeltype !== "r") violations.push(`${key.name}: ${key.conname} must be on delete restrict`);
    if (!key.columns.includes("tenant_id")) violations.push(`${key.name}: ${key.conname} must include tenant_id`);
  }

  const { rows: uniques } = await client.query(`
    select i.indrelid::regclass::text as name, c.relname as index,
      coalesce(pg_get_expr(i.indpred, i.indrelid), '') as predicate,
      exists (select 1 from pg_attribute a where a.attrelid = i.indrelid and a.attname = 'deleted_at') as soft_delete,
      (select coalesce(array_agg(a.attname::text order by a.attname), '{}') from pg_attribute a
        where a.attrelid = i.indrelid and a.attnum = any(i.indkey)) as columns
    from pg_index i join pg_class c on c.oid = i.indexrelid
    where c.relnamespace = 'public'::regnamespace and i.indisunique and not i.indisprimary`);
  for (const { name, index, predicate, soft_delete, columns } of uniques) {
    if (!columns.includes("tenant_id")) violations.push(`${name}: ${index} must include tenant_id`);
    // (tenant_id, id) is the target of the composite foreign keys.
    const countsDeleted = soft_delete && columns.join() !== "id,tenant_id" && !/deleted_at IS NULL/.test(predicate);
    if (countsDeleted && !NEVER_REUSED.has(index)) {
      violations.push(`${name}: ${index} must be partial (where deleted_at is null)`);
    }
  }
  return violations;
}
