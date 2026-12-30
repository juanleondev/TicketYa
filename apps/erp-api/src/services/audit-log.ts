import { type Database, schema } from "@ticketya/erp-db";
import { limaDayRange } from "@ticketya/shared";
import { and, desc, eq, gte, lt, or, sql } from "drizzle-orm";
import { AUDIT_HIDDEN_FIELDS, type AuditLogQuery, type AuditLogResponse } from "../schemas/audit-log";

const { auditLog } = schema;

/** Matches the text in any value of a row, without case. Never in the names of its fields. */
function contains(column: typeof auditLog.before | typeof auditLog.after, text: string) {
  // Without the wildcards of `like`.
  const pattern = `%${text.replace(/[\\%_]/g, "\\$&")}%`;
  return sql`exists (
    select from jsonb_each_text(case jsonb_typeof(${column}) when 'object' then ${column} else '{}' end) as field
    where field.value ilike ${pattern} and field.key not in ${AUDIT_HIDDEN_FIELDS}
  )`;
}

/** Newest first. Ids are UUIDv7, so they sort by the time of each change. */
export async function listAuditLog(
  db: Database,
  tenantId: string,
  { page, pageSize, entity, entityId, q, from, to }: AuditLogQuery,
): Promise<AuditLogResponse> {
  const where = and(
    eq(auditLog.tenantId, tenantId),
    entity ? eq(auditLog.entity, entity) : undefined,
    entityId ? eq(auditLog.entityId, entityId) : undefined,
    q ? or(contains(auditLog.before, q), contains(auditLog.after, q)) : undefined,
    from ? gte(auditLog.createdAt, limaDayRange(from, from).start) : undefined,
    to ? lt(auditLog.createdAt, limaDayRange(to, to).end) : undefined,
  );
  const [total, rows] = await Promise.all([
    db.$count(auditLog, where),
    db
      .select()
      .from(auditLog)
      .where(where)
      .orderBy(desc(auditLog.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  const entries = rows.map(({ tenantId: _tenant, updatedAt: _updated, createdAt, ...entry }) => ({
    ...entry,
    createdAt: createdAt.toISOString(),
  }));
  return { page, pageSize, total, entries };
}
