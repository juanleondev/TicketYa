import { type Database, schema } from "@ticketya/erp-db";
import { and, eq, inArray, notExists, type SQL, sql } from "drizzle-orm";
import { attentionReason, STOPPED_STATUSES, WATCHED_STATUSES } from "./sunat-deadlines";

const { salesDocument, sunatAlert } = schema;

type Reason = (typeof sunatAlert.$inferInsert)["reason"];
type Db = Pick<Database, "select" | "insert">;
type Only = { tenantId: string; documentId: string };
/** An insert has a limit of values. */
const PART = 1000;

/**
 * Saves an alert for each document that needs attention, once for each reason, however often it is
 * called. After each answer of SUNAT it looks at that document. The scheduled runs look at all of
 * them, also when nothing is being sent or the store is closed.
 */
export async function recordAlerts(db: Db, now: Date, only?: Only): Promise<void> {
  // Apart, because one that stops on its last day needs both.
  const stopped = sql<Reason | null>`case
    when ${inArray(salesDocument.status, [...STOPPED_STATUSES])} then ${salesDocument.status} end`;
  await record(db, sql<Reason | null>`nullif(${attentionReason(now)}, 'stopped')`, only);
  await record(db, stopped, only);
}

async function record(db: Db, reason: SQL<Reason | null>, only?: Only): Promise<void> {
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
  // In parts: the ones saved are not found again.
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
    const alerts = found.flatMap(({ reason: why, ...row }) => (why ? [{ ...row, reason: why }] : []));
    if (alerts.length > 0) await db.insert(sunatAlert).values(alerts).onConflictDoNothing();
    if (found.length < PART) return;
  }
}
