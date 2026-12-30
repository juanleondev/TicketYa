import { type Database, newId, schema, type Transaction } from "@ticketya/erp-db";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { recordAudit } from "../lib/audit";
import type { GivenNumber } from "./document-series";
import type { Kind } from "./sendable";

/**
 * After restoring a backup, SUNAT and TicketYa know more than this database: see "After loading" in
 * docs/erp/backups.md. Each register sale gets the document it had, never a second one.
 */
const { recoveredDocument, registerSale, salesDocument, sunatAttempt } = schema;
type Row = typeof recoveredDocument.$inferSelect;
type Reader = { tx: Database | Transaction; tenantId: string };
type Writer = { tx: Transaction; tenantId: string };
export type Recovered = Row & GivenNumber;

const NOTES = ["factura_credit_note", "boleta_credit_note"] as const;

const waiting = (tenantId: string, saleNoteId: string) =>
  and(
    eq(recoveredDocument.tenantId, tenantId),
    eq(recoveredDocument.saleNoteId, saleNoteId),
    isNull(recoveredDocument.documentId),
  );

/**
 * The factura or boleta of a sale that was not issued again yet: `given`, or the `problem` with which it was left. One
 * that stands goes first, whatever the sale had before it or in an earlier copy.
 */
export async function recoveredOf(
  { tx, tenantId }: Reader,
  saleNoteId: string,
): Promise<{ given?: Recovered & { type: "factura" | "boleta" }; problem?: string }> {
  const [row] = await tx
    .select()
    .from(recoveredDocument)
    .where(and(waiting(tenantId, saleNoteId), inArray(recoveredDocument.type, ["factura", "boleta"])))
    .orderBy(sql`${recoveredDocument.problem} is not null`, desc(recoveredDocument.id))
    .limit(1);
  if (row?.problem) return { problem: row.problem };
  return row ? { given: row as Recovered & { type: "factura" | "boleta" } } : {};
}

/** The credit notes that a document had and were not issued again yet. SUNAT may have them, whoever issues them now. */
export async function recoveredNotesFor({ tx, tenantId }: Reader, affectedId: string): Promise<Recovered[]> {
  const [sale] = await tx
    .select({ saleNoteId: registerSale.saleNoteId })
    .from(registerSale)
    .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.documentId, affectedId)));
  if (!sale) return [];
  const rows = await tx
    .select()
    .from(recoveredDocument)
    .where(and(waiting(tenantId, sale.saleNoteId), inArray(recoveredDocument.type, NOTES)))
    .orderBy(asc(recoveredDocument.number));
  return rows as Recovered[];
}

/** The sale has a document now, so none of those it had before waits any more. */
export async function endRecovered({ tx, tenantId }: Writer, saleNoteId: string, documentId: string): Promise<void> {
  await tx
    .update(recoveredDocument)
    .set({ documentId })
    .where(and(waiting(tenantId, saleNoteId), inArray(recoveredDocument.type, ["factura", "boleta"])));
}

/** The document that was just issued has the number again, and SUNAT may have it. */
export async function takeRecovered({ tx, tenantId }: Writer, row: Row, documentId: string): Promise<void> {
  const { id, inConflict } = row;
  await tx
    .update(recoveredDocument)
    .set({ documentId })
    .where(and(eq(recoveredDocument.tenantId, tenantId), eq(recoveredDocument.id, id)));
  await markAsSent({ tx, tenantId }, { table: salesDocument, owner: "documentId" }, documentId);
  if (inConflict) {
    await tx
      .update(salesDocument)
      .set({ status: "conflict", sendNextAt: null })
      .where(and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.id, documentId)));
  }
  await recordAudit(
    tx,
    { tenantId, userId: null },
    {
      action: "sales_document.recovered",
      entity: "sales_document",
      entityId: documentId,
      before: { status: "pending" },
      after: { status: inConflict ? "conflict" : "unknown", document: `${row.series}-${row.number}` },
    },
  );
}

/** What was known of a document that was issued again. */
export async function findRecovered(
  { tx, tenantId }: Reader,
  { id, series, number }: Pick<typeof salesDocument.$inferSelect, "id" | "series" | "number">,
): Promise<Row | undefined> {
  const [row] = await tx
    .select()
    .from(recoveredDocument)
    .where(
      and(
        eq(recoveredDocument.tenantId, tenantId),
        eq(recoveredDocument.documentId, id),
        // Not the ones that it replaced.
        eq(recoveredDocument.series, series),
        eq(recoveredDocument.number, number),
      ),
    );
  return row;
}

/**
 * SUNAT may have it, sent from the database that was lost: saves a send without an answer. It is asked about before it is
 * sent, where it can be, and "already registered" means that it is ours. `unknown`, because `pending` says that SUNAT
 * does not have it.
 */
export async function markAsSent(
  { tx, tenantId }: Writer,
  { table, owner }: Pick<Kind, "table" | "owner">,
  id: string,
  fileId?: string,
): Promise<void> {
  await tx.insert(sunatAttempt).values({ id: newId(), tenantId, [owner]: id, kind: "send" as const, fileId });
  // The three tables have the same columns for the sending.
  const queued = table as typeof salesDocument;
  await tx
    .update(queued)
    .set({ status: "unknown", sendNextAt: new Date(), sendTries: 0 })
    .where(and(eq(queued.tenantId, tenantId), eq(queued.id, id)));
}
