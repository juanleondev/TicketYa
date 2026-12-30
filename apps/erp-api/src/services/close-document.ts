import { schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { and, eq } from "drizzle-orm";
import { IN_FLIGHT_MS, lastDayOf, mayStillBeThere, type PastAttempt } from "../einvoicing/sending";
import { lockBranchRow } from "../lib/branch-access";
import { fail } from "../lib/errors";
import type { Write } from "../lib/write";
import type { CloseDocumentRequest } from "../schemas/sunat-sending";
import { applyCreditNote, undoSale } from "./credit-notes";
import { listDeliveries } from "./document-deliveries";
import type { SalesDocumentRow } from "./sales-documents";
import { SALES_DOCUMENT } from "./sendable";
import { attemptsOf, isWaiting, toPast, update } from "./sunat-sending";

/** The clock of whoever says when the goods came back may be ahead of ours. */
const CLOCK_SLACK_MS = 5 * 60_000;

/**
 * A person settles a document that the sending cannot: nobody will send it again, and its number is never
 * used for another one. "States of a document" in docs/erp/einvoicing.md says when each state fits.
 *
 * Unless SUNAT has it, its goods and its debt come back, also when the sale stands: whoever issues it again
 * would otherwise count them twice.
 */
export async function closeDocument(
  w: Write,
  documentId: string,
  { as, reason, checkedInSunat, goods, returnedAt }: CloseDocumentRequest,
  now = new Date(),
): Promise<void> {
  if (reason.length < 10) fail(400, "Explica el motivo con al menos 10 letras.");
  const row = await lockBranchRow(w, schema.salesDocument, documentId, "Comprobante no encontrado.");
  if (!["needs_fix", "conflict", "rejected"].includes(row.status) && !isWaiting(row.status)) {
    fail(409, "Este comprobante ya no se puede cerrar.");
  }
  const undone = as !== "accepted" && row.affectedId === null;
  if (undone && !goods) fail(400, "Indica si los productos llegaron a salir del almacén.");
  const backAt = goods === "returned" && returnedAt ? new Date(returnedAt) : undefined;
  if (backAt && (backAt < row.soldAt || backAt.getTime() > now.getTime() + CLOCK_SLACK_MS)) {
    fail(400, "La hora en que volvieron los productos debe estar entre la venta y ahora.");
  }
  if (undone && (await isOfRegisterSale(w, documentId))) {
    // Its goods left with the sale of the register, which stays linked to this document. E6 will settle both.
    fail(409, "Este comprobante es de una venta de caja y todavía no se puede cerrar a mano.");
  }
  // The customer has a paper that nobody would send. One that SUNAT rejected has no value either way.
  if (as === "cancelled" && row.status !== "rejected") {
    const given = await listDeliveries(w.tx, w.tenantId, w.branches, documentId);
    if (given.length > 0) fail(409, "Este comprobante ya se entregó al cliente: no se puede cancelar.");
  }
  const target = { kind: SALES_DOCUMENT, tenantId: w.tenantId, id: documentId };
  const past = toPast(await attemptsOf(w.tx, target));
  const last = past.at(-1);
  // Its worker is waiting for the answer, or died a moment ago.
  if (last?.outcome === null && now.getTime() - last.at.getTime() < IN_FLIGHT_MS) {
    fail(409, "Este comprobante se está enviando o consultando ahora. Intenta en unos minutos.");
  }
  // SUNAT said that it has one, and the lookup that would settle it has not worked yet.
  const registered = past.findLast(({ kind }) => kind === "send")?.outcome === "already_registered";
  if (row.status === "rejected") assertFitsRejected(as);
  else if (row.status === "conflict" || registered) assertFitsConflict(as, checkedInSunat, past);
  else assertCanStop(row, as, checkedInSunat, past, now);

  await update(w.tx, target, { status: as, sendNextAt: null, sendTries: 0 });
  await w.audit({
    action: "sales_document.closed",
    entity: "sales_document",
    entityId: documentId,
    before: { status: row.status },
    after: {
      document: `${row.series}-${row.number}`,
      status: as,
      reason,
      checkedInSunat,
      ...(undone && { goods, returnedAt: backAt?.toISOString() }),
    },
  });
  if (undone)
    await undoSale(w, row, { neverMoved: goods === "never_left", backAt: backAt && backAt > now ? now : backAt });
  // It does nothing with a sale.
  else if (as === "accepted") await applyCreditNote(w, row);
}

async function isOfRegisterSale({ tx, tenantId }: Write, documentId: string): Promise<boolean> {
  const { registerSale } = schema;
  const mine = and(eq(registerSale.tenantId, tenantId), eq(registerSale.documentId, documentId));
  return (await tx.$count(registerSale, mine)) > 0;
}

/** SUNAT already said the last word: the document has no validity. */
function assertFitsRejected(as: CloseDocumentRequest["as"]): void {
  if (as !== "cancelled" && as !== "superseded") {
    fail(409, "SUNAT rechazó este comprobante. Ciérralo como cancelado, o reemplázalo por uno nuevo.");
  }
}

/** SUNAT has a document under this number: it is this one, or the sale needs another number. */
function assertFitsConflict(as: CloseDocumentRequest["as"], checkedInSunat: boolean, past: PastAttempt[]): void {
  if (as === "expired" || as === "cancelled") {
    fail(409, "SUNAT ya tiene un comprobante con este número. Confirma que es este, o reemplázalo por uno nuevo.");
  }
  // Otherwise one that is ours could be replaced, and the sale would have two.
  if (!checkedInSunat) fail(409, "Antes busca el número en el portal de SUNAT y mira de quién es el comprobante.");
  const invalid = past.some(({ outcome, invalid }) => invalid || outcome === "rejected" || outcome === "voided");
  if (as === "accepted" && invalid) {
    fail(409, "SUNAT tiene este número como rechazado o anulado. Reemplázalo por uno nuevo.");
  }
}

/** Closing one that SUNAT may have would leave a valid document that here does not count. */
function assertCanStop(
  row: SalesDocumentRow,
  as: CloseDocumentRequest["as"],
  checkedInSunat: boolean,
  past: PastAttempt[],
  now: Date,
) {
  if (as === "accepted") {
    fail(409, "Eso solo se puede con un comprobante en conflicto con SUNAT.");
  }
  // It could still be accepted, with the number the customer may already have.
  if (as === "superseded" && row.status !== "needs_fix") {
    fail(409, "Este comprobante todavía espera a SUNAT: no se puede reemplazar por uno nuevo.");
  }
  const lastDay = lastDayOf(row);
  const shown = lastDay.split("-").reverse().join("/");
  const inTime = toLimaDateString(now) <= lastDay;
  if (as === "expired" && inTime) fail(409, `Este comprobante todavía se puede enviar hasta el ${shown}.`);
  if (!mayStillBeThere(past)) return;
  if (inTime) fail(409, `SUNAT puede tener este comprobante. Se podrá cerrar después del ${shown}, si no aparece.`);
  if (!checkedInSunat) fail(409, "Antes busca el número en el portal de SUNAT y confirma que no existe.");
}
