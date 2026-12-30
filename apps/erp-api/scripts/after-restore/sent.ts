import { type Database, newId, schema } from "@ticketya/erp-db";
import { and, asc, desc, eq } from "drizzle-orm";
import { recordAudit } from "../../src/lib/audit";
import { inTransaction } from "../../src/lib/transaction";
import { DESPATCH_GUIDE } from "../../src/services/guide-sending";
import { SALES_VOID } from "../../src/services/sales-voids";
import { SALES_DOCUMENT } from "../../src/services/sendable";
import { attemptsOf } from "../../src/services/sunat-sending";

const { despatchGuide, salesDocument, salesVoid, sunatAttempt, sunatFile } = schema;

const TABLES = [
  { name: "documents", kind: SALES_DOCUMENT, table: salesDocument },
  { name: "voids", kind: SALES_VOID, table: salesVoid },
  { name: "guides", kind: DESPATCH_GUIDE, table: despatchGuide },
] as const;

export type Marked = Record<(typeof TABLES)[number]["name"], number>;

/**
 * What was waiting to be sent in the copy may have reached SUNAT after it, and the copy does not know. Saves a send
 * without an answer for each one, which is how the sending knows that what SUNAT has under that number may be ours: it asks
 * before sending, and takes "already registered" as accepted instead of as somebody else's.
 *
 * Only `pending` ones. The rest already have their send, or wait for a person.
 */
export async function markSent(db: Database, { apply }: { apply: boolean }): Promise<Marked> {
  return inTransaction(db, async (tx) => {
    const marked: Marked = { documents: 0, voids: 0, guides: 0 };
    for (const { name, kind, table } of TABLES) {
      const waiting = await tx
        .select({ id: table.id, tenantId: table.tenantId })
        .from(table)
        .where(eq(table.status, "pending"))
        .orderBy(asc(table.id))
        .for("update");
      for (const { id, tenantId } of waiting) {
        const last = (await attemptsOf(tx, { kind, tenantId, id })).at(-1);
        // Marked by an earlier run.
        if (last?.kind === "send" && last.outcome === null) continue;
        marked[name]++;
        if (!apply) continue;
        const [file] = await tx
          .select({ id: sunatFile.id })
          .from(sunatFile)
          .where(and(eq(sunatFile.tenantId, tenantId), eq(sunatFile[kind.owner], id)))
          .orderBy(desc(sunatFile.id))
          .limit(1);
        const send = { id: newId(), tenantId, [kind.owner]: id, kind: "send" as const, fileId: file?.id };
        await tx.insert(sunatAttempt).values(send);
        // `pending` would say that SUNAT does not have it.
        await tx
          .update(table)
          .set({ status: "unknown", sendNextAt: new Date(), sendTries: 0 })
          .where(and(eq(table.tenantId, tenantId), eq(table.id, id)));
        await recordAudit(
          tx,
          { tenantId, userId: null },
          {
            action: `${kind.entity}.sent`,
            entity: kind.entity,
            entityId: id,
            before: { status: "pending" },
            after: { status: "unknown" },
          },
        );
      }
    }
    return marked;
  });
}
