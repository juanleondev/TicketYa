import { schema } from "@ticketya/erp-db";
import { IN_FLIGHT_MS } from "../einvoicing/sending";
import { inSunatUntil } from "../einvoicing/voiding";
import { lockBranchRow } from "../lib/branch-access";
import { fail } from "../lib/errors";
import { lockRow } from "../lib/transaction";
import type { Write } from "../lib/write";
import type { CloseVoidRequest } from "../schemas/sunat-sending";
import { hasCreditNote, readVoid, SALES_VOID, voidDocument } from "./sales-voids";
import { attemptsOf, isWaiting, toPast, update } from "./sunat-sending";

/**
 * A person settles the last void of a document, which the sending cannot: nobody will send it again. As `done`, it
 * does the same as when SUNAT says it, also with one that had ended as `late` or `refused` and that SUNAT voided
 * later. As `late`, the document stays valid and can be credited.
 */
export async function closeVoid(
  w: Write,
  documentId: string,
  { as, reason, checkedInSunat }: CloseVoidRequest,
  now = new Date(),
): Promise<void> {
  const { tx, tenantId, branches, audit } = w;
  if (reason.length < 10) fail(400, "Explica el motivo con al menos 10 letras.");
  const { id } = await readVoid(tx, tenantId, branches, documentId);
  // Before its document, in the same order as the sending.
  const row = await lockRow(tx, schema.salesVoid, tenantId, id);
  const document = await lockBranchRow(w, schema.salesDocument, documentId, "Comprobante no encontrado.");
  if (!row) throw new Error("The void is missing");
  const open = row.status === "needs_fix" || isWaiting(row.status);
  if (row.status === "done" || (!open && as === "late")) fail(409, "Esta anulación ya terminó.");
  const target = { kind: SALES_VOID, tenantId, id };
  const past = toPast(await attemptsOf(tx, target));
  const last = past.at(-1);
  // Its worker is waiting for the answer, or died a moment ago.
  if (last?.outcome === null && now.getTime() - last.at.getTime() < IN_FLIGHT_MS) {
    fail(409, "La anulación se está enviando o consultando ahora. Intenta en unos minutos.");
  }
  const until = inSunatUntil({ status: row.status, past });
  if (!checkedInSunat && (as === "done" || until)) {
    fail(409, "Antes busca el comprobante en el portal de SUNAT y mira si está anulado.");
  }
  if (as === "done" && (await hasCreditNote(tx, tenantId, documentId))) {
    fail(409, "Este comprobante tiene una nota de crédito, así que no se puede anular.");
  }
  // SUNAT could still void one that here would be valid, and that somebody credits.
  if (as === "late" && until && now < until) {
    const hours = Math.ceil((until.getTime() - now.getTime()) / 3_600_000);
    const wait = hours === 1 ? "una hora" : `${hours} horas`;
    fail(409, `SUNAT todavía puede anularlo. Si en ${wait} sigue vigente en su portal, intenta otra vez.`);
  }
  await update(tx, target, { status: as, sendNextAt: null, sendTries: 0 });
  await audit({
    action: "sales_void.closed",
    entity: "sales_void",
    entityId: id,
    before: { status: row.status },
    after: { document: `${document.series}-${document.number}`, status: as, reason, checkedInSunat },
  });
  if (as === "done") await voidDocument(w, { ...row, requestedAt: row.createdAt });
}
