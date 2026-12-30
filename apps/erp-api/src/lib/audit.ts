import { schema, type Transaction } from "@ticketya/erp-db";

export interface AuditEntry {
  /** `<entity>.<verb>`, for example `company.updated`. */
  action: string;
  /** Table of the row. */
  entity: string;
  entityId: string;
  /** The row before and after the change. Leave out secrets. */
  before?: unknown;
  after?: unknown;
}

/** `userId` is null when the system makes the change (queues, scheduled jobs). */
export async function recordAudit(
  tx: Transaction,
  actor: { tenantId: string; userId: string | null },
  ...entries: AuditEntry[]
): Promise<void> {
  if (entries.length > 0) await tx.insert(schema.auditLog).values(entries.map((entry) => ({ ...actor, ...entry })));
}
