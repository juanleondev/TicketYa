import { type Database, schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { EInvoicingProvider } from "../einvoicing/provider";
import {
  afterVoid,
  canVoidOn,
  firstVoidStep,
  mayBeThere,
  needsNewNotice,
  ticketOf,
  VOID_DAYS,
  type VoidSituation,
  type VoidStepOutcome,
} from "../einvoicing/voiding";
import { type BranchAccess, lockBranchRow, systemBranches } from "../lib/branch-access";
import { fail } from "../lib/errors";
import { lockRow } from "../lib/transaction";
import type { SystemWrite, Write } from "../lib/write";
import type { SalesVoid, VoidSalesDocumentRequest } from "../schemas/sales-documents";
import { hasOpenVoid, undoSale } from "./credit-notes";
import { readSalesDocument, type SavedDocument, toIssueRequest, toVoid } from "./sales-documents";
import type { BaseFacts, Context, Kind, Sendable } from "./sendable";

const { CREDIT_NOTE_TYPES, documentDelivery, salesDocument, salesVoid, sunatNoticeCount, UNRESOLVED_STATUSES } = schema;
export type SalesVoidRow = typeof salesVoid.$inferSelect;
type Reader = Pick<Database, "select">;

const NOT_FOUND = "Comprobante no encontrado.";
/** The current system of a business may number its own notices of the same day: ours start far from them. */
const FIRST_NOTICE = 50_001;

export const SALES_VOID: Kind = { table: salesVoid, entity: "sales_void", owner: "voidId", pausedBy: "documentId" };

/**
 * Asks to void a factura or a boleta that the customer never got. The document stays valid, with its stock and
 * its debt, until SUNAT voids it: see `settled` below.
 */
export async function requestVoid(
  w: Write,
  documentId: string,
  { reason, goodsLeft }: VoidSalesDocumentRequest,
): Promise<{ void: SalesVoid; id: string }> {
  const { tx, tenantId, userId, audit } = w;
  // Also stops a credit note at the same time, which locks it too.
  const document = await lockBranchRow(w, salesDocument, documentId, NOT_FOUND);
  if (isCreditNote(document.type)) fail(409, "Una nota de crédito no se puede anular.");
  if (document.status !== "accepted") fail(409, "Solo puedes anular un comprobante que SUNAT aceptó.");
  if (!canVoidOn(toLimaDateString(new Date()), document.issueDate)) {
    fail(409, `Ya pasaron los ${VOID_DAYS} días para anularlo. Emite una nota de crédito.`);
  }
  // Whoever prints it locks the document too. What was given before we saved it, only the owner knows.
  const given = and(eq(documentDelivery.tenantId, tenantId), eq(documentDelivery.documentId, documentId));
  if ((await tx.$count(documentDelivery, given)) > 0) {
    fail(
      409,
      "Este comprobante ya se imprimió para el cliente, así que no se puede anular. Emite una nota de crédito.",
    );
  }
  if (await hasOpenVoid(tx, tenantId, documentId)) fail(409, "Este comprobante ya tiene una anulación en curso.");
  if (await hasCreditNote(tx, tenantId, documentId)) {
    fail(409, "Este comprobante tiene una nota de crédito, así que no se puede anular.");
  }
  const [row] = await tx
    .insert(salesVoid)
    .values({ tenantId, documentId, reason, goodsLeft, requestedBy: userId })
    .returning();
  if (!row) throw new Error("The void was not inserted");
  await audit({
    action: "sales_void.created",
    entity: "sales_void",
    entityId: row.id,
    after: { document: `${document.series}-${document.number}`, reason, goodsLeft, status: row.status },
  });
  return { void: toVoid(row), id: row.id };
}

/** One that SUNAT accepted or may still accept. Lock the document first. */
export const hasCreditNote = async (tx: Write["tx"], tenantId: string, documentId: string): Promise<boolean> =>
  (await tx.$count(
    salesDocument,
    and(
      eq(salesDocument.tenantId, tenantId),
      eq(salesDocument.affectedId, documentId),
      inArray(salesDocument.status, [...UNRESOLVED_STATUSES, "accepted"]),
    ),
  )) > 0;

const isCreditNote = (type: string) => CREDIT_NOTE_TYPES.some((note) => note === type);

/** The last one of a document, or 404. */
export async function readVoid(
  db: Reader,
  tenantId: string,
  branches: BranchAccess,
  documentId: string,
): Promise<SalesVoidRow & { issueDate: string }> {
  const [found] = await db
    .select({ row: salesVoid, issueDate: salesDocument.issueDate })
    .from(salesVoid)
    .innerJoin(
      salesDocument,
      and(eq(salesDocument.tenantId, salesVoid.tenantId), eq(salesDocument.id, salesVoid.documentId)),
    )
    .where(
      and(
        eq(salesVoid.tenantId, tenantId),
        eq(salesVoid.documentId, documentId),
        branches.where(salesDocument.branchId),
      ),
    )
    .orderBy(desc(salesVoid.id))
    .limit(1);
  if (!found) fail(404, "Este comprobante no tiene una anulación.");
  return { ...found.row, issueDate: found.issueDate };
}

type On = Context<
  EInvoicingProvider,
  BaseFacts & { saved: SavedDocument; reason: string; goodsLeft: boolean; requestedAt: Date }
>;

const situationOf = ({ provider, facts, progress }: On): VoidSituation => ({
  ...progress,
  canLookUp: provider.canLookUp({ series: facts.saved.document.series }),
});

/** Voids of facturas and boletas. Their rules are in `einvoicing/voiding.ts`. */
export function salesVoids(
  connect: Sendable<EInvoicingProvider, On["facts"], VoidStepOutcome>["connect"],
): Sendable<EInvoicingProvider, On["facts"], VoidStepOutcome> {
  return {
    ...SALES_VOID,
    connect,
    async load(tx, tenantId, id) {
      const [row] = await tx
        .select()
        .from(salesVoid)
        .where(and(eq(salesVoid.tenantId, tenantId), eq(salesVoid.id, id)));
      if (!row) throw new Error("The void is missing");
      const saved = await readSalesDocument(tx, tenantId, systemBranches(), row.documentId);
      return {
        issuerRuc: saved.document.issuerRuc,
        pausedBy: { documentId: row.documentId },
        saved,
        reason: row.reason,
        goodsLeft: row.goodsLeft,
        requestedAt: row.createdAt,
      };
    },
    firstStep: (on) => firstVoidStep(situationOf(on)),
    needsNewFile: (on, signedWithCurrentAccount) => needsNewNotice(situationOf(on), signedWithCurrentAccount),
    async prepare({ provider, facts: { saved, reason }, progress }, tx) {
      const { document } = saved;
      const { issuer, customer, igvPercentage, totals, currency } = toIssueRequest(saved);
      const { series, number, issueDate, tenantId } = document;
      const type = document.type === "factura" ? "factura" : "boleta";
      const noticeDate = toLimaDateString(progress.now);
      const sequence = await takeNotice(tx, tenantId, type, noticeDate);
      const notice = { issuer, documentsDate: issueDate, noticeDate, sequence };
      return provider.prepareVoid(
        type === "factura"
          ? { type, ...notice, documents: [{ series, number, reason }] }
          : { type, ...notice, currency, documents: [{ series, number, customer, igvPercentage, totals }] },
      );
    },
    async send({ provider, facts, progress }, payload) {
      // One that may have arrived goes again whatever the day: SUNAT says what it did with the first.
      const { issueDate } = facts.saved.document;
      if (!mayBeThere(progress.past) && !canVoidOn(toLimaDateString(progress.now), issueDate)) {
        return { kind: "late" };
      }
      return provider.void(payload);
    },
    lookUp({ provider, facts, progress }) {
      const { issuerRuc, type, series, number } = facts.saved.document;
      const ref = { issuerRuc, type: type === "factura" ? type : "boleta", series, number } as const;
      return provider.getVoidStatus(ref, ticketOf(progress.past));
    },
    decide: (step, outcome, on) => afterVoid(step, outcome as VoidStepOutcome, situationOf(on)),
    async settled(w, { facts }, status) {
      if (status === "done") await voidDocument(w, { ...facts, documentId: facts.saved.document.id });
    },
  };
}

/** Once its void is `done`: the document has no validity, and its sale is undone. The second time it does nothing. */
export async function voidDocument(
  w: SystemWrite,
  {
    documentId,
    reason,
    goodsLeft,
    requestedAt,
  }: Pick<On["facts"], "reason" | "goodsLeft" | "requestedAt"> & { documentId: string },
): Promise<void> {
  const { tx, tenantId, audit } = w;
  const document = await lockRow(tx, salesDocument, tenantId, documentId);
  if (!document) throw new Error("The voided document is missing");
  if (document.status === "voided") return;
  const mine = and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.id, document.id));
  await tx.update(salesDocument).set({ status: "voided", sendNextAt: null }).where(mine);
  await audit({
    action: "sales_document.voided",
    entity: "sales_document",
    entityId: document.id,
    before: { status: document.status },
    after: { status: "voided", reason },
  });
  await undoSale(w, document, goodsLeft ? { backAt: requestedAt } : { neverMoved: true });
}

/** The next number, which nobody else can take until the commit. */
async function takeNotice(tx: Write["tx"], tenantId: string, kind: "factura" | "boleta", day: string): Promise<number> {
  const [row] = await tx
    .insert(sunatNoticeCount)
    .values({ tenantId, kind, day, last: FIRST_NOTICE })
    .onConflictDoUpdate({
      target: [sunatNoticeCount.tenantId, sunatNoticeCount.kind, sunatNoticeCount.day],
      set: { last: sql`${sunatNoticeCount.last} + 1` },
    })
    .returning({ last: sunatNoticeCount.last });
  if (!row) throw new Error("The notice has no number");
  return row.last;
}
