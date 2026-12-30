import { schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { IN_FLIGHT_MS, lastSendingDay, mayStillBeThere } from "../einvoicing/sending";
import { lockBranchRow } from "../lib/branch-access";
import { fail } from "../lib/errors";
import type { Write } from "../lib/write";
import type { CloseDocumentRequest } from "../schemas/sunat-sending";
import type { SalesDocumentRow } from "./sales-documents";
import { attemptsOf, isWaiting, toPast, update } from "./sunat-sending";

/**
 * A person settles a document that the sending cannot: nobody will send it again, and its number is never
 * used for another one. "States of a document" in docs/erp/einvoicing.md says when each state fits.
 */
export async function closeDocument(
  w: Write,
  documentId: string,
  { as, reason, checkedInSunat }: CloseDocumentRequest,
  now = new Date(),
): Promise<void> {
  const row = await lockBranchRow(w, schema.salesDocument, documentId, "Comprobante no encontrado.");
  if (row.status === "conflict") assertFitsConflict(as, checkedInSunat);
  else await assertCanStop(w, row, as, checkedInSunat, now);

  await update(w.tx, row, { status: as, sendNextAt: null, sendTries: 0 });
  await w.audit({
    action: "sales_document.closed",
    entity: "sales_document",
    entityId: documentId,
    before: { status: row.status },
    after: { status: as, reason, checkedInSunat },
  });
}

/** SUNAT has a document under this number, so the sending already stopped. */
function assertFitsConflict(as: CloseDocumentRequest["as"], checkedInSunat: boolean): void {
  if (as === "expired" || as === "cancelled") {
    fail(409, "SUNAT ya tiene un comprobante con este número. Confirma que es este, o reemplázalo por uno nuevo.");
  }
  if (as === "accepted" && !checkedInSunat) {
    fail(409, "Antes busca el número en el portal de SUNAT y confirma que es este comprobante.");
  }
}

/** Closing one that SUNAT may have would leave a valid document that here does not count. */
async function assertCanStop(
  { tx, tenantId }: Write,
  row: SalesDocumentRow,
  as: CloseDocumentRequest["as"],
  checkedInSunat: boolean,
  now: Date,
): Promise<void> {
  if (row.status !== "needs_fix" && !isWaiting(row.status)) fail(409, "Este comprobante ya no se puede cerrar.");
  if (as === "accepted" || as === "superseded") {
    fail(409, "Eso solo se puede con un comprobante en conflicto con SUNAT.");
  }
  const past = toPast(await attemptsOf(tx, tenantId, row.id));
  const last = past.at(-1);
  // Its worker is waiting for the answer, or died a moment ago.
  if (last?.outcome === null && now.getTime() - last.at.getTime() < IN_FLIGHT_MS) {
    fail(409, "Este comprobante se está enviando o consultando ahora. Intenta en unos minutos.");
  }

  const lastDay = lastSendingDay(row);
  const inTime = toLimaDateString(now) <= lastDay;
  if (as === "expired" && inTime) fail(409, `Este comprobante todavía se puede enviar hasta el ${lastDay}.`);
  if (!mayStillBeThere(past)) return;
  if (inTime) fail(409, `SUNAT puede tener este comprobante. Se podrá cerrar después del ${lastDay}, si no aparece.`);
  if (!checkedInSunat) fail(409, "Antes busca el número en el portal de SUNAT y confirma que no existe.");
}
