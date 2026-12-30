import { type Database, schema } from "@ticketya/erp-db";
import { type Decimal, decimal } from "@ticketya/erp-db/decimal";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { fail } from "../lib/errors";
import type { Write } from "../lib/write";
import { CREDIT_NOTE_REASONS, type IssueSalesDocumentRequest } from "../schemas/sales-documents";

const { despatchGuide, despatchGuideLine, salesDocument, salesDocumentLine } = schema;
type GuideRow = typeof despatchGuide.$inferSelect;
type GuideLineRow = typeof despatchGuideLine.$inferSelect;
export type InvoicedGuide = Pick<GuideRow, "id" | "series" | "number">;

/** Neither refused nor given up: what they say still counts. */
export const STANDING_STATUSES = [...schema.UNRESOLVED_STATUSES, "accepted"] as const;
/** The notes that take units back, and not only money. */
const UNIT_REASONS = Object.entries(CREDIT_NOTE_REASONS)
  .filter(([, { credits }]) => credits !== "amount")
  .map(([code]) => code);

export const stands = (status: GuideRow["status"]) => STANDING_STATUSES.some((standing) => standing === status);

/** Those that a document may name for SUNAT. */
const MAX_GUIDES = 100;

type Kind = Pick<GuideRow, "reason" | "salesDocumentId" | "movesStock" | "status">;
/** Not sold already with a factura, a boleta or a sale of the register. */
const isUnsold = (guide: Kind) => !guide.salesDocumentId && guide.movesStock;
/** Whether its goods are to be invoiced, now or once SUNAT accepts it. */
export const canBeInvoiced = (guide: Kind) => guide.reason === "sale" && isUnsold(guide) && stands(guide.status);

/**
 * What the documents that stand have invoiced of each line of a guide, by id. An accepted credit note gives it back
 * when the goods stayed with the customer: when they came back there is nothing to invoice.
 */
export async function invoicedOf(db: Pick<Database, "select">, tenantId: string, lineIds: string[]) {
  const invoiced = new Map<string, Decimal>();
  if (lineIds.length === 0) return invoiced;
  const add = (rows: { id: string | null; quantity: string }[], sign: "1" | "-1") => {
    for (const { id, quantity } of rows) {
      if (id) invoiced.set(id, (invoiced.get(id) ?? decimal("0")).plus(decimal(quantity).times(sign)));
    }
  };
  const ofGuide = and(eq(salesDocumentLine.tenantId, tenantId), inArray(salesDocumentLine.guideLineId, lineIds));
  const itsDocument = and(
    eq(salesDocument.tenantId, salesDocumentLine.tenantId),
    eq(salesDocument.id, salesDocumentLine.documentId),
    inArray(salesDocument.status, STANDING_STATUSES),
  );
  add(
    await db
      .select({ id: salesDocumentLine.guideLineId, quantity: salesDocumentLine.quantity })
      .from(salesDocumentLine)
      .innerJoin(salesDocument, itsDocument)
      .where(ofGuide),
    "1",
  );
  const note = alias(salesDocument, "note");
  const credit = alias(salesDocumentLine, "credit");
  add(
    await db
      .select({ id: salesDocumentLine.guideLineId, quantity: credit.quantity })
      .from(salesDocumentLine)
      .innerJoin(salesDocument, itsDocument)
      .innerJoin(
        credit,
        and(eq(credit.tenantId, salesDocumentLine.tenantId), eq(credit.affectedLineId, salesDocumentLine.id)),
      )
      .innerJoin(note, and(eq(note.tenantId, credit.tenantId), eq(note.id, credit.documentId)))
      .where(
        and(ofGuide, eq(note.status, "accepted"), eq(note.movesStock, false), inArray(note.reasonCode, UNIT_REASONS)),
      ),
    "-1",
  );
  return invoiced;
}

/**
 * Locks the guides that a document invoices, so that several documents never invoice more than what left, and
 * gives the line of each line of the document that comes from one. Before products and customers.
 */
export async function holdGuideLines(
  { tx, tenantId, branches }: Write,
  { branchId, customerId, lines }: Pick<IssueSalesDocumentRequest, "branchId" | "customerId" | "lines">,
): Promise<{ guides: InvoicedGuide[]; guideLines: (GuideLineRow | undefined)[] }> {
  const ids = [...new Set(lines.flatMap(({ guide }) => guide?.id ?? []))];
  if (ids.length === 0) return { guides: [], guideLines: [] };
  branches.assertCanWrite(branchId);
  if (ids.length > MAX_GUIDES) fail(409, `Un comprobante puede facturar ${MAX_GUIDES} guías como máximo.`);
  const rows = await tx
    .select()
    .from(despatchGuide)
    .where(and(eq(despatchGuide.tenantId, tenantId), inArray(despatchGuide.id, ids)))
    .orderBy(asc(despatchGuide.id))
    .for("no key update");
  // Of another branch is as if it did not exist: nobody learns what the others have.
  const guides = new Map(rows.filter((row) => row.branchId === branchId).map((row) => [row.id, row]));
  if (guides.size < ids.length) fail(404, "Guía no encontrada en esta sucursal.");
  for (const guide of guides.values()) {
    const name = `${guide.series}-${guide.number}`;
    if (guide.reason !== "sale") fail(409, `La guía ${name} no es de una venta: no se puede facturar.`);
    if (!isUnsold(guide)) fail(409, `Los productos de la guía ${name} ya se vendieron con otro comprobante.`);
    if (guide.recipientId !== customerId) fail(409, `El cliente debe ser el destinatario de la guía ${name}.`);
    if (!stands(guide.status)) fail(409, `La guía ${name} no es válida para SUNAT: no se puede facturar.`);
    // The document names it, and until then its goods may not leave.
    if (guide.status !== "accepted") fail(409, `SUNAT todavía no aceptó la guía ${name}: no se puede facturar.`);
  }

  const saved = await tx
    .select()
    .from(despatchGuideLine)
    .where(and(eq(despatchGuideLine.tenantId, tenantId), inArray(despatchGuideLine.guideId, ids)));
  const invoiced = await invoicedOf(
    tx,
    tenantId,
    saved.map(({ id }) => id),
  );
  const guideLines = lines.map(({ guide: asked, quantity }) => {
    if (!asked) return undefined;
    const guide = guides.get(asked.id);
    const name = `${guide?.series}-${guide?.number}`;
    const line = saved.find(({ guideId, position }) => guideId === asked.id && position === asked.position);
    if (!line) return fail(404, `La guía ${name} no tiene la línea ${asked.position}.`);
    const before = invoiced.get(line.id) ?? decimal("0");
    const left = decimal(line.quantity).minus(before);
    if (left.lt(quantity)) {
      fail(409, `De la guía ${name} quedan ${left.toFixed()} de "${line.description}" por facturar.`);
    }
    // The same line may come twice, with two prices.
    invoiced.set(line.id, before.plus(quantity));
    return line;
  });
  const byNumber = [...guides.values()].sort((a, b) => a.series.localeCompare(b.series) || a.number - b.number);
  return { guides: byNumber.map(({ id, series, number }) => ({ id, series, number })), guideLines };
}

/** The guides that a document invoices, in order. */
export async function guidesOf(
  db: Pick<Database, "selectDistinct">,
  tenantId: string,
  documentId: string,
): Promise<InvoicedGuide[]> {
  return db
    .selectDistinct({ series: despatchGuide.series, number: despatchGuide.number, id: despatchGuide.id })
    .from(salesDocumentLine)
    .innerJoin(
      despatchGuideLine,
      and(
        eq(despatchGuideLine.tenantId, salesDocumentLine.tenantId),
        eq(despatchGuideLine.id, salesDocumentLine.guideLineId),
      ),
    )
    .innerJoin(
      despatchGuide,
      and(eq(despatchGuide.tenantId, despatchGuideLine.tenantId), eq(despatchGuide.id, despatchGuideLine.guideId)),
    )
    .where(and(eq(salesDocumentLine.tenantId, tenantId), eq(salesDocumentLine.documentId, documentId)))
    .orderBy(sql`1`, sql`2`);
}
