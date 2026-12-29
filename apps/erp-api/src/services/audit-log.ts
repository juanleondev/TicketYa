import { type Database, schema } from "@ticketya/erp-db";
import { and, desc, eq } from "drizzle-orm";
import type { AuditLogQuery, AuditLogResponse } from "../schemas/audit-log";

const { auditLog } = schema;

/** Newest first. Ids are UUIDv7, so they sort by the time of each change. */
export async function listAuditLog(
  db: Database,
  tenantId: string,
  { page, pageSize, entity, entityId }: AuditLogQuery,
): Promise<AuditLogResponse> {
  const where = and(
    eq(auditLog.tenantId, tenantId),
    entity ? eq(auditLog.entity, entity) : undefined,
    entityId ? eq(auditLog.entityId, entityId) : undefined,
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
