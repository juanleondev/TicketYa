import { schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { guideInSunatUntil, guideMayBeThere, lastGuideDay } from "../einvoicing/guiding";
import { IN_FLIGHT_MS, type PastAttempt } from "../einvoicing/sending";
import { lockBranchRow } from "../lib/branch-access";
import { fail } from "../lib/errors";
import type { Write } from "../lib/write";
import type { CloseGuideRequest } from "../schemas/despatch-guides";
import { type DespatchGuideRow, GUIDE_NOT_FOUND } from "./despatch-guides";
import { STANDING_STATUSES } from "./guide-invoicing";
import { DESPATCH_GUIDE } from "./guide-sending";
import { reverseStock } from "./stock";
import { attemptsOf, isWaiting, toPast, update } from "./sunat-sending";

const { despatchGuide, despatchGuideLine, salesDocument, salesDocumentLine, stockMovement } = schema;
type As = CloseGuideRequest["as"];

/** The clock of whoever says when the goods came back may be ahead of ours. */
const CLOCK_SLACK_MS = 5 * 60_000;
const LOOK_IT_UP = "Antes busca el número en el portal de SUNAT y confirma qué pasó con la guía.";

/**
 * A person settles a guide: one that they voided in SUNAT's portal, one that the sending cannot finish, or one that
 * ended without validity and whose goods nobody said where they are. Unless SUNAT has it, the goods that it took out
 * come back, once, also when another guide will replace it: that one takes them out again. The goods of a transfer are
 * of the transfer. Like a document, its number is never used for another one.
 */
export async function closeGuide(
  w: Write,
  guideId: string,
  { as, reason, checkedInSunat, goods, returnedAt }: CloseGuideRequest,
  now = new Date(),
): Promise<void> {
  if (reason.length < 10) fail(400, "Explica el motivo con al menos 10 letras.");
  const row = await lockBranchRow(w, despatchGuide, guideId, GUIDE_NOT_FOUND);
  const undone = as !== "accepted" && row.movesStock;
  if (undone && !goods) fail(400, "Indica si los productos llegaron a salir del almacén.");
  const backAt = goods === "returned" && returnedAt ? new Date(returnedAt) : now;
  if (backAt < row.issuedAt || backAt.getTime() > now.getTime() + CLOCK_SLACK_MS) {
    fail(400, "La hora en que volvieron los productos debe estar entre la guía y ahora.");
  }
  const target = { kind: DESPATCH_GUIDE, tenantId: w.tenantId, id: guideId };
  const past = toPast(await attemptsOf(w.tx, target));
  await assertFits(w, row, { as, checkedInSunat }, past, now);
  // Closed before as expired: the history would say something of its goods that did not happen.
  if (undone && (await cameBack(w, guideId))) fail(409, "Esta guía ya se cerró y sus productos ya volvieron al stock.");

  await update(w.tx, target, { status: as, sendNextAt: null, sendTries: 0 });
  await w.audit({
    action: as === "voided" ? "despatch_guide.voided" : "despatch_guide.closed",
    entity: "despatch_guide",
    entityId: guideId,
    before: { status: row.status },
    after: {
      document: `${row.series}-${row.number}`,
      status: as,
      reason,
      checkedInSunat,
      ...(undone && { goods, ...(goods === "returned" && returnedAt && { returnedAt: backAt.toISOString() }) }),
    },
  });
  if (!undone) return;
  const occurredAt = backAt > now ? now : backAt;
  await reverseStock(w, { type: "despatch_guide", id: guideId, occurredAt }, undefined, {
    neverMoved: goods === "never_left",
  });
}

async function assertFits(
  w: Write,
  row: DespatchGuideRow,
  { as, checkedInSunat }: Pick<CloseGuideRequest, "as" | "checkedInSunat">,
  past: PastAttempt[],
  now: Date,
): Promise<void> {
  const { status } = row;
  if (status === "accepted") {
    if (as !== "voided") fail(409, "SUNAT aceptó esta guía. Si no se usó, anúlala primero en el portal de SUNAT.");
    if (!checkedInSunat) fail(409, LOOK_IT_UP);
    const name = await invoicedBy(w, row.id);
    if (name) fail(409, `La guía ya está en el comprobante ${name}, así que no se puede anular.`);
    return;
  }
  if (as === "voided") fail(409, "Solo se anula una guía que SUNAT aceptó.");
  // It has no validity: what is left to say is where the goods are.
  if (status === "rejected" || status === "expired") {
    if (isGivenUp(as)) return;
    fail(409, "Esta guía no es válida para SUNAT. Cancélala, o reemplázala por una nueva.");
  }
  if (status !== "conflict" && status !== "needs_fix" && !isWaiting(status)) {
    fail(409, "Esta guía ya no se puede cerrar.");
  }
  const last = past.at(-1);
  // Its worker is waiting for the answer, or died a moment ago.
  if (last?.outcome === null && now.getTime() - last.at.getTime() < IN_FLIGHT_MS) {
    fail(409, "Esta guía se está enviando o consultando ahora. Intenta en unos minutos.");
  }
  if (status === "conflict") {
    if (as !== "accepted" && as !== "superseded") {
      fail(409, "SUNAT ya tiene una guía con este número. Confirma que es esta, o reemplázala por una nueva.");
    }
    if (!checkedInSunat) fail(409, LOOK_IT_UP);
    if (as === "accepted" && past.some(({ outcome, invalid }) => invalid || outcome === "rejected")) {
      fail(409, "SUNAT tiene este número como rechazado. Reemplázala por una guía nueva.");
    }
    return;
  }
  if (as === "accepted") fail(409, "Eso solo se puede con una guía en conflicto con SUNAT.");
  const lastDay = lastGuideDay(row.issueDate);
  const shown = lastDay.split("-").reverse().join("/");
  const inTime = toLimaDateString(now) <= lastDay;
  if (as === "expired" && inTime) fail(409, `Esta guía todavía se puede enviar hasta el ${shown}.`);
  if (!guideMayBeThere(past)) return;
  if (inTime) fail(409, `SUNAT puede tener esta guía. Se podrá cerrar después del ${shown}, si no aparece.`);
  if (!checkedInSunat) fail(409, LOOK_IT_UP);
  // It received this one in time, and nobody would ask for its ticket again.
  const until = guideInSunatUntil(past);
  if (until && now < until) {
    const hours = Math.ceil((until.getTime() - now.getTime()) / 3_600_000);
    const wait = hours === 1 ? "una hora" : `${hours} horas`;
    fail(409, `SUNAT todavía puede aceptar esta guía. Si en ${wait} no aparece en su portal, intenta otra vez.`);
  }
}

async function cameBack({ tx, tenantId }: Write, guideId: string): Promise<boolean> {
  const [found] = await tx
    .select({ id: stockMovement.id })
    .from(stockMovement)
    .where(
      and(
        eq(stockMovement.tenantId, tenantId),
        eq(stockMovement.sourceType, "despatch_guide"),
        eq(stockMovement.sourceId, guideId),
        isNotNull(stockMovement.reversesId),
      ),
    )
    .limit(1);
  return found !== undefined;
}

const isGivenUp = (as: As) => as === "cancelled" || as === "superseded";

/** A document that stands and invoices this guide: without the guide, its goods never left. */
async function invoicedBy({ tx, tenantId }: Write, guideId: string): Promise<string | null> {
  const [found] = await tx
    .select({ series: salesDocument.series, number: salesDocument.number })
    .from(despatchGuideLine)
    .innerJoin(
      salesDocumentLine,
      and(
        eq(salesDocumentLine.tenantId, despatchGuideLine.tenantId),
        eq(salesDocumentLine.guideLineId, despatchGuideLine.id),
      ),
    )
    .innerJoin(
      salesDocument,
      and(eq(salesDocument.tenantId, salesDocumentLine.tenantId), eq(salesDocument.id, salesDocumentLine.documentId)),
    )
    .where(
      and(
        eq(despatchGuideLine.tenantId, tenantId),
        eq(despatchGuideLine.guideId, guideId),
        inArray(salesDocument.status, STANDING_STATUSES),
      ),
    )
    .limit(1);
  return found ? `${found.series}-${found.number}` : null;
}
