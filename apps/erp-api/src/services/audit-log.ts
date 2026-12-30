import { type Database, schema } from "@ticketya/erp-db";
import { limaDayRange } from "@ticketya/shared";
import { and, desc, eq, gte, lt, or, sql } from "drizzle-orm";
import type { AuditLogQuery, AuditLogResponse } from "../schemas/audit-log";

const { auditLog } = schema;

/** Matches the text anywhere in a JSON value, without case. */
function contains(column: typeof auditLog.before | typeof auditLog.after, text: string) {
  // As JSON writes it (`"` is `\"` there), and without the wildcards of `like`.
  const pattern = JSON.stringify(text)
    .slice(1, -1)
    .replace(/[\\%_]/g, "\\$&");
  return sql`${column}::text ilike ${`%${pattern}%`}`;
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
