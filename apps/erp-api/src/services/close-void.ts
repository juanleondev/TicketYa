import { schema } from "@ticketya/erp-db";
import { IN_FLIGHT_MS } from "../einvoicing/sending";
import { isInSunat } from "../einvoicing/voiding";
import { fail } from "../lib/errors";
import { lockRow } from "../lib/transaction";
import type { Write } from "../lib/write";
import type { CloseVoidRequest } from "../schemas/sunat-sending";
import { readVoid, SALES_VOID, voidDocument } from "./sales-voids";
import { attemptsOf, isWaiting, toPast, update } from "./sunat-sending";

/** SUNAT answers a notice in minutes. After this long, what its portal shows is final. */
const ANSWERED_MS = 24 * 60 * 60_000;

/**
 * A person settles the last void of a document, which the sending cannot: nobody will send it again. As `done`, it
 * does the same as when SUNAT says it. As `late`, the document stays valid and can be credited.
 */
export async function closeVoid(
  w: Write,
  documentId: string,
  { as, reason, checkedInSunat }: CloseVoidRequest,
  now = new Date(),
): Promise<void> {
  const { tx, tenantId, branches, audit } = w;
  const { id } = await readVoid(tx, tenantId, branches, documentId);
  // Before its document, in the same order as the sending.
  const row = await lockRow(tx, schema.salesVoid, tenantId, id);
  if (!row || (row.status !== "needs_fix" && !isWaiting(row.status))) fail(409, "Esta anulación ya terminó.");
  const target = { kind: SALES_VOID, tenantId, id };
  const past = toPast(await attemptsOf(tx, target));
  const last = past.at(-1);
  // Its worker is waiting for the answer, or died a moment ago.
  if (last?.outcome === null && now.getTime() - last.at.getTime() < IN_FLIGHT_MS) {
    fail(409, "La anulación se está enviando o consultando ahora. Intenta en unos minutos.");
  }
  const inSunat = isInSunat({ status: row.status, past });
  if (!checkedInSunat && (as === "done" || inSunat)) {
    fail(409, "Antes busca el comprobante en el portal de SUNAT y mira si está anulado.");
  }
  // SUNAT could still void one that here would be valid, and that somebody credits.
  const sent = past.findLast(({ kind }) => kind === "send")?.at;
  if (as === "late" && inSunat && sent && now.getTime() - sent.getTime() < ANSWERED_MS) {
    fail(409, "SUNAT todavía puede anularlo. Si mañana sigue vigente en su portal, podrás cerrar la anulación.");
  }
  await update(tx, target, { status: as, sendNextAt: null, sendTries: 0 });
  await audit({
    action: "sales_void.closed",
    entity: "sales_void",
    entityId: id,
    before: { status: row.status },
    after: { status: as, reason, checkedInSunat },
  });
  if (as === "done") await voidDocument(w, { ...row, requestedAt: row.createdAt });
}
