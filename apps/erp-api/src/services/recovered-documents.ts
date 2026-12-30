import { type Database, newId, schema, type Transaction } from "@ticketya/erp-db";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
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

/** The credit notes of a sale that were not issued again yet. */
export async function recoveredNotesOf({ tx, tenantId }: Reader, saleNoteId: string): Promise<Recovered[]> {
  const rows = await tx
    .select()
    .from(recoveredDocument)
    .where(and(waiting(tenantId, saleNoteId), inArray(recoveredDocument.type, NOTES)))
    .orderBy(asc(recoveredDocument.number));
  return rows as Recovered[];
}

/** The one of a document with that total, whoever issues it now: SUNAT would credit the sale twice with another number. */
export async function recoveredNoteFor(
  { tx, tenantId }: Reader,
  affectedId: string,
  total: string,
): Promise<Recovered | undefined> {
  const [sale] = await tx
    .select({ saleNoteId: registerSale.saleNoteId })
    .from(registerSale)
    .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.documentId, affectedId)));
  return sale && (await recoveredNotesOf({ tx, tenantId }, sale.saleNoteId)).find((note) => note.total === total);
}

/** The document that was just issued has the number again, and SUNAT may have it. */
export async function takeRecovered({ tx, tenantId }: Writer, { id }: Row, documentId: string): Promise<void> {
  await tx
    .update(recoveredDocument)
    .set({ documentId })
    .where(and(eq(recoveredDocument.tenantId, tenantId), eq(recoveredDocument.id, id)));
  await markAsSent({ tx, tenantId }, { table: salesDocument, owner: "documentId" }, documentId);
}

export async function isRecovered({ tx, tenantId }: Reader, documentId: string): Promise<boolean> {
  const own = and(eq(recoveredDocument.tenantId, tenantId), eq(recoveredDocument.documentId, documentId));
  return (await tx.$count(recoveredDocument, and(own, isNotNull(recoveredDocument.number)))) > 0;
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
