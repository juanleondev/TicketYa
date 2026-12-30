import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { fail } from "../lib/errors";
import { SALES_DOCUMENT } from "./sendable";
import { markAsSent } from "./sunat-sending";

/**
 * Documents that a register sale got after the backup that was restored: see "Get the documents again" in
 * docs/erp/backups.md. Each sale gets its own again, never a second one.
 */
const { recoveredDocument } = schema;
type Row = typeof recoveredDocument.$inferSelect;
type Reader = { tx: Database | Transaction; tenantId: string };

const waiting = (tenantId: string, saleNoteId: string) =>
  and(
    eq(recoveredDocument.tenantId, tenantId),
    eq(recoveredDocument.saleNoteId, saleNoteId),
    isNull(recoveredDocument.documentId),
  );

/** The factura or boleta of a sale that does not have its number yet. */
export async function recoveredOf({ tx, tenantId }: Reader, saleNoteId: string) {
  const [row] = await tx
    .select()
    .from(recoveredDocument)
    .where(and(waiting(tenantId, saleNoteId), inArray(recoveredDocument.type, ["factura", "boleta"])));
  return row as (Row & { type: "factura" | "boleta" }) | undefined;
}

/** The credit note of a sale that does not have its number yet. */
export async function recoveredNoteOf({ tx, tenantId }: Reader, saleNoteId: string): Promise<Row | undefined> {
  const types = ["factura_credit_note", "boleta_credit_note"] as const;
  const notes = await tx
    .select()
    .from(recoveredDocument)
    .where(and(waiting(tenantId, saleNoteId), inArray(recoveredDocument.type, types)));
  if (notes.length > 1) {
    const names = notes.map(({ series, number }) => `${series}-${number}`).join(", ");
    fail(409, `Esta venta ya tenía varias notas de crédito: ${names}. Revísalas.`);
  }
  return notes[0];
}

/** The document that was just issued has the number again, and SUNAT may have it. */
export async function takeRecovered(
  { tx, tenantId }: { tx: Transaction; tenantId: string },
  { id }: Row,
  documentId: string,
): Promise<void> {
  await tx
    .update(recoveredDocument)
    .set({ documentId })
    .where(and(eq(recoveredDocument.tenantId, tenantId), eq(recoveredDocument.id, id)));
  await markAsSent(tx, { kind: SALES_DOCUMENT, tenantId, id: documentId });
}
