import type { DocumentStatusV1 } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/erp-db";
import { centsToAmount } from "@ticketya/erp-db/decimal";
import { and, eq } from "drizzle-orm";
import { inTransaction } from "../../src/lib/transaction";

const { company, recoveredDocument, salesDocument } = schema;
type Row = typeof recoveredDocument.$inferInsert;

/** What happens with a document that TicketYa knows and the copy does not have. */
export type Known = { tenantId: string; name: string; total: string; what: "again" | "person" | "no business" };

/** Its number is used, and the sale waits for a person: SUNAT refused it, or it does not stand for something else. */
const problemOf = ({ state, reason, series, number }: NonNullable<DocumentStatusV1["document"]>): string | null =>
  state === "accepted" || state === "pending"
    ? null
    : `Antes de restaurar el respaldo tenía ${series}-${number}, que no quedó válido. ${reason ?? "Está anulado."}`;

function rowsOf(tenantId: string, { saleNoteId, document, creditNotes }: DocumentStatusV1): Row[] {
  if (!document?.series || !document.number) return [];
  const { type } = document;
  const notes = creditNotes.flatMap(({ series, number, state, amount }) =>
    // One that SUNAT refused credits nothing, and its number is not used again: the series is past it.
    series && number && state !== "rejected"
      ? [{ tenantId, saleNoteId, type: `${type}_credit_note` as const, series, number, total: centsToAmount(amount) }]
      : [],
  );
  const issued = {
    ...{ tenantId, saleNoteId, type, series: document.series, number: document.number },
    issuedAt: document.issuedAt ? new Date(document.issuedAt) : null,
    total: centsToAmount(document.total),
    problem: problemOf(document),
  };
  return [issued, ...notes];
}

/**
 * Saves the documents of register sales that TicketYa knows and the copy does not have. When their sales come again,
 * or for those that are in the copy still without one, each gets its own: see `services/recovered-documents.ts`.
 */
export async function loadDocuments(
  db: Database,
  statuses: { tenantId: string; status: DocumentStatusV1 }[],
  { apply }: { apply: boolean },
): Promise<Known[]> {
  return inTransaction(db, async (tx) => {
    const businesses = new Set((await tx.select({ id: company.tenantId }).from(company)).map(({ id }) => id));
    const known: Known[] = [];
    for (const row of statuses.flatMap(({ tenantId, status }) => rowsOf(tenantId, status))) {
      const { tenantId, series, number, total, problem } = row;
      const base = { tenantId, name: `${series}-${number}`, total };
      if (!businesses.has(tenantId)) {
        known.push({ ...base, what: "no business" });
        continue;
      }
      const same = and(
        eq(salesDocument.tenantId, tenantId),
        eq(salesDocument.series, series),
        eq(salesDocument.number, number),
      );
      if ((await tx.$count(salesDocument, same)) > 0) continue;
      known.push({ ...base, what: problem ? "person" : "again" });
      if (apply) await tx.insert(recoveredDocument).values(row).onConflictDoNothing();
    }
    return known;
  });
}
