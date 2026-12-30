import { type Database, schema } from "@ticketya/erp-db";
import { and, asc, eq } from "drizzle-orm";
import { recordAudit } from "../../src/lib/audit";
import { inTransaction } from "../../src/lib/transaction";
import { MAX_DOCUMENT_NUMBER } from "../../src/schemas/document-series";
import type { UsedNumber } from "./ticketya";

const { documentSeries } = schema;

export interface RaisedSeries {
  tenantId: string;
  series: string;
  /** The largest number seen anywhere but in the copy. Null when nobody knows of any. */
  lastSeen: number | null;
  from: number;
  to: number;
  /** It was deleted in the copy and somebody saw its numbers: it comes back, inactive. */
  restored: boolean;
}

/** Those of the database that was damaged, if it can still be read. */
export async function numbersIn(damaged: Database): Promise<UsedNumber[]> {
  const rows = await damaged
    .select({ tenantId: documentSeries.tenantId, series: documentSeries.series, next: documentSeries.nextNumber })
    .from(documentSeries);
  return rows.flatMap(({ next, ...row }) => (next > 1 ? [{ ...row, number: next - 1 }] : []));
}

/**
 * After loading a backup, moves every series past the numbers given since the copy: past the largest one seen,
 * and `skip` more for those that nobody saw. All of them, because the ERP gives numbers that TicketYa never hears of.
 * A gap is legal and a repeated number is not. The numbers skipped count as given, so that nobody can lower or delete the
 * series, nor change the RUC of its company. All or nothing.
 */
export async function raiseSeries(
  db: Database,
  used: readonly UsedNumber[],
  { skip, apply }: { skip: number; apply: boolean },
): Promise<{ raised: RaisedSeries[]; missing: UsedNumber[] }> {
  const lastSeen = new Map<string, UsedNumber>();
  for (const seen of used) {
    const key = `${seen.tenantId} ${seen.series}`;
    if (seen.number > (lastSeen.get(key)?.number ?? 0)) lastSeen.set(key, seen);
  }
  return inTransaction(db, async (tx) => {
    const rows = await tx
      .select()
      .from(documentSeries)
      .orderBy(asc(documentSeries.tenantId), asc(documentSeries.series))
      .for("update");
    const raised: RaisedSeries[] = [];
    // Of this try: after a deadlock all of this runs again.
    const found = new Set<string>();
    for (const before of rows) {
      const { id, tenantId, series, nextNumber } = before;
      const key = `${tenantId} ${series}`;
      const seen = lastSeen.get(key)?.number ?? null;
      // A deleted one never gave a number in the copy. If nobody saw one since, it stays as it is.
      if (before.deletedAt && seen === null) continue;
      found.add(key);
      // One more than the largest number is a series that is used up.
      const to = Math.min(Math.max(nextNumber, (seen ?? 0) + 1) + skip, MAX_DOCUMENT_NUMBER + 1);
      const restored = before.deletedAt !== null;
      const lastNumber = to > 1 ? to - 1 : null;
      if (to === nextNumber && lastNumber === before.lastNumber && !restored) continue;
      raised.push({ tenantId, series, lastSeen: seen, from: nextNumber, to, restored });
      if (!apply) continue;
      const [after] = await tx
        .update(documentSeries)
        .set({ nextNumber: to, lastNumber, ...(restored && { active: false, deletedAt: null, deletedBy: null }) })
        .where(and(eq(documentSeries.tenantId, tenantId), eq(documentSeries.id, id)))
        .returning();
      await recordAudit(
        tx,
        { tenantId, userId: null },
        { action: "document_series.updated", entity: "document_series", entityId: id, before, after },
      );
    }
    return { raised, missing: [...lastSeen].flatMap(([key, seen]) => (found.has(key) ? [] : [seen])) };
  });
}
