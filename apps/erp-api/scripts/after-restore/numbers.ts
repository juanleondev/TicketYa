import { type Database, schema } from "@ticketya/erp-db";
import { and, asc, eq } from "drizzle-orm";
import { recordAudit } from "../../src/lib/audit";
import { inTransaction } from "../../src/lib/transaction";
import { MAX_DOCUMENT_NUMBER } from "../../src/schemas/document-series";
import type { KnownSale } from "./ticketya";

const { documentSeries } = schema;

/** A number that was given to a document, wherever it was seen. */
export interface UsedNumber {
  tenantId: string;
  series: string;
  number: number;
}

export interface RaisedSeries {
  tenantId: string;
  series: string;
  /** The largest number seen anywhere. Null when nobody knows of any. */
  lastSeen: number | null;
  from: number;
  to: number;
}

/** The numbers of the documents that TicketYa knows, with their credit notes. */
export function numbersOf(sales: readonly KnownSale[]): UsedNumber[] {
  return sales.flatMap(({ tenantId, status: { document, creditNotes } }) =>
    [document, ...creditNotes].flatMap((item) =>
      item?.series && item.number ? [{ tenantId, series: item.series, number: item.number }] : [],
    ),
  );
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
 * A gap is legal and a repeated number is not. All or nothing.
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
    for (const before of rows) {
      const { id, tenantId, series, nextNumber } = before;
      const key = `${tenantId} ${series}`;
      const seen = lastSeen.get(key)?.number ?? null;
      // A deleted one never gave a number in the copy. If nobody saw one since, it stays as it is.
      if (before.deletedAt && seen === null) continue;
      lastSeen.delete(key);
      // One more than the largest number is a series that is used up.
      const to = Math.min(Math.max(nextNumber, (seen ?? 0) + 1) + skip, MAX_DOCUMENT_NUMBER + 1);
      raised.push({ tenantId, series, lastSeen: seen, from: nextNumber, to });
      if (!apply || to === nextNumber) continue;
      const [after] = await tx
        .update(documentSeries)
        .set({ nextNumber: to })
        .where(and(eq(documentSeries.tenantId, tenantId), eq(documentSeries.id, id)))
        .returning();
      await recordAudit(
        tx,
        { tenantId, userId: null },
        { action: "document_series.updated", entity: "document_series", entityId: id, before, after },
      );
    }
    return { raised, missing: [...lastSeen.values()] };
  });
}
