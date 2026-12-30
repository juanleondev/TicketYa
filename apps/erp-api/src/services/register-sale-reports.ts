import { createHash } from "node:crypto";
import { createMessage, type DocumentStatusV1, MAX_STATUSES, type Message } from "@ticketya/contracts";
import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { amountToCents } from "@ticketya/erp-db/decimal";
import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { describeError } from "../lib/errors";
import { ticketya } from "../lib/ticketya";
import { inSnapshot } from "../lib/transaction";
import type { Bindings } from "../types";
import { lastIssues } from "./sunat-attention";

const { registerSale, registerSaleReport, salesDocument, ticketyaMessage } = schema;

type Sale = typeof registerSale.$inferSelect;
type SalesDocument = typeof salesDocument.$inferSelect;
type Due = { id: string; revision: number; sale: Sale };
type Status = Message<"document.status">;

/** Calls per run. What is left goes with the next change, or in the scheduled run. */
const MAX_CALLS = 20;
const FIRST_RETRY_MINUTES = 5;
const MAX_RETRY_MINUTES = 6 * 60;

const isDue = and(
  lt(registerSaleReport.confirmedRevision, registerSaleReport.revision),
  sql`${registerSaleReport.nextTryAt} <= now()`,
);

/**
 * Tells TicketYa the document and the state of the sales that changed (`document.status` of the contract). Call it after
 * the commit of whatever changed them. Two at once only repeat a message, which does no harm. Never throws: what TicketYa
 * does not take stays in `register_sale_report`, for the next call or the scheduled run.
 */
export async function reportSales(db: Database, env: Bindings, tenantId: string): Promise<void> {
  try {
    for (let calls = 0; calls < MAX_CALLS; calls++) {
      const { due, messages } = await inSnapshot(db, (tx) => readDue(tx, tenantId));
      if (due.length === 0) return;
      const saved = await send(env, tenantId, messages);
      if (!saved) return await postpone(db, tenantId, due);
      const [confirmed, failed] = [due.filter(({ id }) => saved.has(id)), due.filter(({ id }) => !saved.has(id))];
      await confirm(db, tenantId, confirmed);
      // They wait, so the next call is for others.
      await postpone(db, tenantId, failed);
    }
  } catch (error) {
    console.error(`The documents of the sales of ${tenantId} were not reported: ${describeError(error)}`);
  }
}

/** Scheduled run: what TicketYa did not take when it changed. */
export async function reportAllSales(db: Database, env: Bindings): Promise<void> {
  const tenants = await db
    .selectDistinct({ tenantId: registerSaleReport.tenantId })
    .from(registerSaleReport)
    .where(isDue);
  for (const { tenantId } of tenants) await reportSales(db, env, tenantId);
}

/** The ids of the reports that TicketYa has. Null when it did not answer. */
async function send(env: Bindings, tenantId: string, messages: Map<string, Status>): Promise<Set<string> | null> {
  if (messages.size === 0) return new Set();
  try {
    const received = new Set(await ticketya(env).saveDocumentStatuses(tenantId, [...messages.values()]));
    return new Set([...messages].filter(([, message]) => received.has(message.id)).map(([id]) => id));
  } catch {
    // Already logged.
    return null;
  }
}

/** The revisions that were sent, not the current ones: a sale may have changed meanwhile, and that is still to be sent. */
const revisionsOf = (reports: Due[]) =>
  sql.join(
    reports.map(({ id, revision }) => sql`(${id}::uuid, ${revision}::bigint)`),
    sql`, `,
  );

async function confirm(db: Database, tenantId: string, reports: Due[]): Promise<void> {
  if (reports.length === 0) return;
  await db.execute(sql`update ${registerSaleReport} report set confirmed_revision = sent.revision, updated_at = now()
    from (values ${revisionsOf(reports)}) sent (id, revision)
    where report.tenant_id = ${tenantId} and report.id = sent.id and report.confirmed_revision < sent.revision`);
}

async function postpone(db: Database, tenantId: string, reports: Due[]): Promise<void> {
  if (reports.length === 0) return;
  const minutes = sql`least(${FIRST_RETRY_MINUTES} * power(4, least(${registerSaleReport.tries}, 5)), ${MAX_RETRY_MINUTES})`;
  await db
    .update(registerSaleReport)
    .set({
      tries: sql`${registerSaleReport.tries} + 1`,
      nextTryAt: sql`now() + ${minutes} * interval '1 minute'`,
    })
    .where(
      and(
        eq(registerSaleReport.tenantId, tenantId),
        sql`(${registerSaleReport.id}, ${registerSaleReport.revision}) in (${revisionsOf(reports)})`,
      ),
    );
}

/** What is due with its message, by the id of its report. One without a message could not be built. */
async function readDue(tx: Transaction, tenantId: string): Promise<{ due: Due[]; messages: Map<string, Status> }> {
  const due = await tx
    .select({
      id: registerSaleReport.id,
      revision: registerSaleReport.revision,
      sale: registerSale,
    })
    .from(registerSaleReport)
    .innerJoin(
      registerSale,
      and(
        eq(registerSale.tenantId, registerSaleReport.tenantId),
        eq(registerSale.id, registerSaleReport.registerSaleId),
      ),
    )
    .where(and(eq(registerSaleReport.tenantId, tenantId), isDue))
    .orderBy(asc(registerSaleReport.nextTryAt))
    .limit(MAX_STATUSES);
  const statuses = await readStatuses(tx, tenantId, due);
  const messages = new Map<string, Status>();
  for (const { id, revision, sale } of due) {
    try {
      const data = statuses(sale, revision);
      // A revision is the time of its change.
      const envelope = { id: messageIdOf(id, revision), tenantId, occurredAt: new Date(revision).toISOString() };
      messages.set(id, createMessage({ ...envelope, type: "document.status", version: 1, data }));
    } catch (error) {
      console.error(`The status of register sale ${sale.id} could not be built: ${describeError(error)}`);
    }
  }
  return { due, messages };
}

/** The same each time that a revision is sent: a UUID of version 8, made of what it names. */
function messageIdOf(reportId: string, revision: number): string {
  const hash = createHash("sha256").update(`${reportId} ${revision}`).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** Everything that the statuses of these sales need, and how to build each one. */
async function readStatuses(tx: Transaction, tenantId: string, due: Due[]) {
  const documentIds = due.flatMap(({ sale }) => sale.documentId ?? []);
  const voided = due.flatMap(({ sale }) => (sale.voidedAt ? [sale.saleNoteId] : []));
  // One after another: a transaction has a single connection.
  const documents = documentIds.length
    ? await tx
        .select()
        .from(salesDocument)
        .where(
          and(
            eq(salesDocument.tenantId, tenantId),
            sql`(${inArray(salesDocument.id, documentIds)} or ${inArray(salesDocument.affectedId, documentIds)})`,
          ),
        )
        .orderBy(asc(salesDocument.issuedAt), asc(salesDocument.id))
    : [];
  const issues = await lastIssues(tx, tenantId, "documentId", documentIds);
  const requests = voided.length
    ? await tx
        .selectDistinctOn([ticketyaMessage.saleNoteId], {
          saleNoteId: ticketyaMessage.saleNoteId,
          messageId: ticketyaMessage.messageId,
        })
        .from(ticketyaMessage)
        .where(
          and(
            eq(ticketyaMessage.tenantId, tenantId),
            inArray(ticketyaMessage.saleNoteId, voided),
            eq(ticketyaMessage.type, "sale_note.voided"),
          ),
        )
        // The first one counts, as in `voidSale`.
        .orderBy(ticketyaMessage.saleNoteId, asc(ticketyaMessage.id))
    : [];
  const requestOf = new Map(requests.map(({ saleNoteId, messageId }) => [saleNoteId, messageId]));
  return (sale: Sale, revision: number): DocumentStatusV1 => {
    const document = documents.find(({ id }) => id === sale.documentId);
    const reason = issues
      .get(document?.id ?? "")
      ?.map(({ message }) => message)
      .join(" ");
    const creditNotes = documents
      .filter(({ affectedId }) => document && affectedId === document.id)
      .map(describeCreditNote);
    const credited = creditNotes.reduce((sum, { state, amount }) => sum + (state === "accepted" ? amount : 0), 0);
    const isVoid = isSaleVoid(sale, document, credited);
    return {
      saleNoteId: sale.saleNoteId,
      revision,
      document: document ? describeDocument(document, isVoid, reason || null) : describeWaiting(sale, isVoid),
      void: sale.voidedAt
        ? {
            requestId: requestOf.get(sale.saleNoteId) ?? null,
            state: isVoid ? "accepted" : "pending",
            // What stopped it, while it waits for someone.
            reason: isVoid ? null : sale.documentProblemDetail,
          }
        : null,
      creditNotes,
    };
  };
}

/** Void at SUNAT too: nothing valid is left of its document. `credited`: cents of its accepted credit notes. */
export function isSaleVoid(
  sale: Pick<Sale, "status" | "voidedAt">,
  document: Pick<SalesDocument, "status" | "total"> | null | undefined,
  credited: number,
): boolean {
  if (sale.status === "voided") return true;
  if (!sale.voidedAt || !document) return false;
  if (["rejected", "expired", "cancelled", "voided"].includes(document.status)) return true;
  return document.status === "accepted" && credited >= amountToCents(document.total);
}

/** Why a document that has its number does not stand, when SUNAT did not say it. */
export const IN_REVIEW_REASONS: Partial<Record<SalesDocument["status"], string>> = {
  needs_fix: "Tiene un dato que corregir en el ERP antes de enviarlo a SUNAT.",
  conflict: "SUNAT ya tiene otro comprobante con este número. Hay que revisarlo en el ERP.",
  expired: "Venció el plazo para enviarlo a SUNAT. Hay que revisarlo en el ERP.",
  cancelled: "Se cerró en el ERP sin que SUNAT lo reciba. La venta sigue sin comprobante.",
  superseded: "Se cerró en el ERP para emitir otro. La venta sigue sin comprobante.",
  voided: "Está anulado en SUNAT. La venta sigue sin comprobante.",
};

type Document = NonNullable<DocumentStatusV1["document"]>;
type CreditNote = DocumentStatusV1["creditNotes"][number];

function stateOf(status: SalesDocument["status"], isVoid: boolean): Document["state"] {
  if (status === "accepted" || status === "rejected") return status;
  if (isVoid) return status === "voided" ? "voided" : "cancelled";
  return status in IN_REVIEW_REASONS ? "in_review" : "pending";
}

function describeDocument(document: SalesDocument, isVoid: boolean, answer: string | null): Document {
  const { id, type, series, number, status, total, issuedAt } = document;
  const state = stateOf(status, isVoid);
  const known = status === "needs_fix" ? answer : null;
  const reasons: Partial<Record<Document["state"], string | null>> = {
    rejected: answer ?? "SUNAT no aceptó este comprobante.",
    in_review: known ?? IN_REVIEW_REASONS[status] ?? null,
  };
  return {
    id,
    type: type === "factura" ? "factura" : "boleta",
    series,
    number,
    // The PDF and its QR are asked for when somebody prints it.
    pdfPath: null,
    qrText: null,
    state,
    total: amountToCents(total),
    reason: reasons[state] ?? null,
    issuedAt: issuedAt.toISOString(),
  };
}

/** What the customer asked for and is not issued yet. Null when they did not ask for any. */
function describeWaiting(sale: Sale, isVoid: boolean): Document | null {
  if (!sale.requestedDocument) return null;
  const problem = isVoid ? null : sale.documentProblemDetail;
  return {
    id: sale.id,
    type: sale.requestedDocument,
    ...{ series: null, number: null, pdfPath: null, qrText: null, issuedAt: null },
    state: isVoid ? "cancelled" : problem ? "in_review" : "pending",
    total: amountToCents(sale.total ?? "0"),
    reason: problem,
  };
}

function describeCreditNote({ id, series, number, status, total }: SalesDocument): CreditNote {
  const state =
    status === "accepted"
      ? "accepted"
      : ["rejected", "expired", "cancelled", "superseded", "voided"].includes(status)
        ? "rejected"
        : "pending";
  return { id, series, number, pdfPath: null, state, amount: amountToCents(total) };
}
