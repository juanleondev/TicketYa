import { type Database, schema } from "@ticketya/erp-db";
import { and, eq, inArray, notExists, sql } from "drizzle-orm";
import { attentionReason, WATCHED_STATUSES } from "./sunat-deadlines";

const { salesDocument, sunatAlert } = schema;

/**
 * Saves an alert for each document that needs attention, once for each reason, however often it is
 * called. Returns how many are new. After each answer of SUNAT it looks at that document. The
 * scheduled runs look at all of them, also when nothing is being sent or the store is closed.
 */
export async function recordAlerts(
  db: Pick<Database, "select" | "insert">,
  now: Date,
  only?: { tenantId: string; documentId: string },
): Promise<number> {
  const reason = sql<(typeof sunatAlert.$inferInsert)["reason"] | null>`case
    when ${attentionReason(now)} = 'stopped' then ${salesDocument.status} else ${attentionReason(now)}
  end`;
  const known = db
    .select({ id: sunatAlert.id })
    .from(sunatAlert)
    .where(
      and(
        eq(sunatAlert.tenantId, salesDocument.tenantId),
        eq(sunatAlert.documentId, salesDocument.id),
        sql`${sunatAlert.reason} = ${reason}`,
      ),
    );
  let saved = 0;
  // In parts, since an insert has a limit of values. The ones saved are not found again.
  for (;;) {
    const found = await db
      .select({ tenantId: salesDocument.tenantId, documentId: salesDocument.id, reason })
      .from(salesDocument)
      .where(
        and(
          only && and(eq(salesDocument.tenantId, only.tenantId), eq(salesDocument.id, only.documentId)),
          inArray(salesDocument.status, [...WATCHED_STATUSES]),
          sql`${reason} is not null`,
          notExists(known),
        ),
      )
      .limit(PART);
    const alerts = found.flatMap(({ reason, ...row }) => (reason ? [{ ...row, reason }] : []));
    if (alerts.length === 0) return saved;
    const rows = await db.insert(sunatAlert).values(alerts).onConflictDoNothing().returning({ id: sunatAlert.id });
    saved += rows.length;
    if (found.length < PART) return saved;
  }
}

const PART = 1000;
