import { type Database, schema } from "@ticketya/erp-db";
import { decimal, toQuantity } from "@ticketya/erp-db/decimal";
import { and, asc, eq, gt, inArray, isNull, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { describeError, refusalOf } from "../lib/errors";
import { type SendJob, trySendSoon } from "../lib/send-queue";
import type { Write } from "../lib/write";
import { INVALID_STATUSES, type IssueCreditNoteRequest } from "../schemas/sales-documents";
import type { Bindings } from "../types";
import { hasOpenVoid, issueCreditNote, whatIsLeft } from "./credit-notes";
import { holdProducts } from "./products";
import { readItems } from "./register-sale-reads";
import { asSystem, changeSale, type Hold, lockSale, notInTheFuture, type Sale } from "./register-sales";
import { nameOf } from "./sales-documents";
import { moveStock, reverseStock } from "./stock";

const { registerSale, salesDocument, salesDocumentLine, stockMovement, UNRESOLVED_STATUSES } = schema;
type DocumentRow = typeof salesDocument.$inferSelect;
type Change = { status: Sale["status"]; job?: SendJob } | null;

/** Sales per run: the scheduled one comes back for the rest. */
const MAX_SALES = 200;

const ENDINGS: Partial<Record<DocumentRow["status"], string>> = {
  rejected: "SUNAT rechazó",
  voided: "Se anuló",
};

/**
 * Brings the register sales up to date with what happened to their documents, each one in its own transaction:
 *
 * - One that is void in TicketYa gets the credit note of its document, once SUNAT has accepted the document. When
 *   SUNAT accepts the note, or the document lost its validity in another way, its goods come back.
 * - One that stands, but whose document has no validity, can be issued again. Never by itself: with the same data it
 *   would end the same.
 *
 * Call it after anything that changes a document, once it is saved. What fails is left for the scheduled run. Returns
 * the credit notes to send. The sale is locked before its document, as when it is issued.
 */
export async function followDocuments(db: Database, tenantId?: string): Promise<SendJob[]> {
  const note = alias(salesDocument, "note");
  const isAnswered = notExists(
    db
      .select({ id: note.id })
      .from(note)
      .where(
        and(
          eq(note.tenantId, salesDocument.tenantId),
          eq(note.affectedId, salesDocument.id),
          inArray(note.status, [...UNRESOLVED_STATUSES]),
        ),
      ),
  );
  const tried = sql`${registerSale.documentTriedAt} asc nulls first`;
  const turn = sql`row_number() over (partition by ${registerSale.tenantId} order by ${tried}, ${registerSale.soldAt})`;
  const behind = await db
    .select({ id: registerSale.id, tenantId: registerSale.tenantId })
    .from(registerSale)
    .innerJoin(
      salesDocument,
      and(eq(salesDocument.tenantId, registerSale.tenantId), eq(salesDocument.id, registerSale.documentId)),
    )
    .where(
      and(
        tenantId ? eq(registerSale.tenantId, tenantId) : undefined,
        inArray(registerSale.status, ["invoiced", "void_pending"]),
        or(
          inArray(salesDocument.status, [...INVALID_STATUSES]),
          and(eq(registerSale.status, "void_pending"), eq(salesDocument.status, "accepted"), isAnswered),
        ),
      ),
    )
    .orderBy(turn, tried, asc(registerSale.soldAt))
    .limit(MAX_SALES);
  const jobs: SendJob[] = [];
  for (const sale of behind) {
    try {
      const change = await asSystem(db, sale.tenantId, (hold) => follow(hold, sale.id));
      if (change?.job) jobs.push(change.job);
    } catch (error) {
      const message = refusalOf(error);
      if (message === undefined) console.error(`Register sale ${sale.id} was left behind: ${describeError(error)}`);
      // It goes last the next time, so that it never takes the place of the others.
      await asSystem(db, sale.tenantId, (hold) => noteProblem(hold, sale.id, message)).catch(() =>
        console.error("Nor could its try be saved"),
      );
    }
  }
  return jobs;
}

/** `followDocuments` for whoever already saved what they had to: a failure is left for the scheduled run. */
export async function tryFollow(db: Database, env: Pick<Bindings, "ERP_SENDS">, tenantId: string): Promise<void> {
  try {
    await trySendSoon(env, await followDocuments(db, tenantId));
  } catch (error) {
    console.error(`Register sales were left for the scheduled run: ${describeError(error)}`);
  }
}

async function follow(hold: Hold, id: string): Promise<Change> {
  const { tx, tenantId } = hold;
  const sale = await lockSale(hold, id);
  if (!sale?.documentId || (sale.status !== "invoiced" && sale.status !== "void_pending")) return null;
  const [document] = await tx
    .select()
    .from(salesDocument)
    .where(and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.id, sale.documentId)))
    // As who issues a credit note or a void of it: they wait for each other here.
    .for("no key update");
  if (!document) throw new Error("The document of the sale is missing");
  const isOver = INVALID_STATUSES.some((status) => status === document.status);
  if (sale.status === "invoiced") return isOver ? issueAgain(hold, sale, document) : null;
  if (isOver) return finishVoid(hold, sale, document);
  if (document.status !== "accepted" || (await hasOpenVoid(tx, tenantId, document.id))) return null;
  return creditRest(hold, sale, document);
}

/** The sale stands without a valid document. Its goods and its money stay as they are. */
async function issueAgain(hold: Hold, sale: Sale, document: DocumentRow): Promise<Change> {
  const name = `${document.type === "factura" ? "la factura" : "la boleta"} ${nameOf(document)}`;
  const status = "to_invoice";
  const after = await changeSale(hold, sale, {
    status,
    documentId: null,
    documentProblem: "document",
    documentProblemDetail: `${ENDINGS[document.status] ?? "Se cerró"} ${name}. Revisa los datos y emite otra.`,
  });
  await hold.audit({
    action: "register_sale.reopened",
    entity: "register_sale",
    entityId: sale.id,
    before: { ...sale, document: nameOf(document) },
    after,
  });
  return { status };
}

/** The credit note of all that its document still has, or the end of the void if there is nothing left. */
async function creditRest(hold: Hold, sale: Sale, document: DocumentRow): Promise<Change> {
  const { tx, tenantId } = hold;
  const notes = await tx
    .select({ status: salesDocument.status, createdAt: salesDocument.createdAt })
    .from(salesDocument)
    .where(and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.affectedId, document.id)));
  if (notes.some(({ status }) => UNRESOLVED_STATUSES.some((unresolved) => unresolved === status))) return null;
  const { left, untouched } = await whatIsLeft(hold as Write, document);
  const rest = left.filter(({ quantity, total }) => quantity.gt("0") && total.gt("0"));
  if (rest.length === 0) return finishVoid(hold, sale, document);
  const { voidedAt } = sale;
  // The same note would end the same, and use up another number.
  if (voidedAt && notes.some(({ status, createdAt }) => status !== "accepted" && createdAt > voidedAt)) {
    await keepProblem(
      hold,
      sale,
      "document",
      "SUNAT no aceptó la nota de crédito de esta anulación. Emite otra desde el comprobante.",
    );
    return null;
  }
  // The goods come back with the sale, which knows which ones left and from where: see `returnGoods`.
  const common = { reason: `Anulación de la venta ${sale.series}-${sale.number}`, returnsGoods: false };
  const input: IssueCreditNoteRequest = untouched
    ? { ...common, reasonCode: "01" }
    : {
        ...common,
        reasonCode: "07",
        lines: rest.map(({ line: { position }, quantity }) => ({ position, quantity: toQuantity(quantity) })),
      };
  // The user of the system is nobody, as in the documents of the registers.
  const issued = await issueCreditNote(hold as Write, document.id, input);
  await changeSale(hold, sale, { documentProblem: null, documentProblemDetail: null, documentTriedAt: new Date() });
  return { status: sale.status, job: { tenantId, documentId: issued.document.id } };
}

/** Its document has no validity any more, or was credited whole: the void that waited for it is done. */
async function finishVoid(hold: Hold, sale: Sale, document: DocumentRow): Promise<Change> {
  await returnGoods(hold, sale, document);
  const status = "voided";
  const after = await changeSale(hold, sale, { status, documentProblem: null, documentProblemDetail: null });
  await hold.audit({
    action: "register_sale.voided",
    entity: "register_sale",
    entityId: sale.id,
    before: sale,
    after,
  });
  return { status };
}

/** What the sale took out and did not come back with a credit note that somebody issued before. */
async function returnGoods(hold: Hold, sale: Sale, document: DocumentRow): Promise<void> {
  const { tx, tenantId } = hold;
  const occurredAt = notInTheFuture(sale.voidedAt ?? new Date());
  const source = { type: "sale_note", id: sale.saleNoteId, occurredAt } as const;
  const back = await returnedWithNotes(hold, document.id);
  if (back.size === 0) {
    await reverseStock(hold, source);
    return;
  }
  const items = await readItems(tx, tenantId, sale);
  const out = await tx
    .select()
    .from(stockMovement)
    .where(
      and(
        eq(stockMovement.tenantId, tenantId),
        eq(stockMovement.sourceType, source.type),
        eq(stockMovement.sourceId, source.id),
        isNull(stockMovement.reversesId),
      ),
    );
  const whole: string[] = [];
  const part: Parameters<typeof moveStock>[2][number][] = [];
  // The document has the lines of the sale, in the same order.
  for (const [index, { stockLine }] of items.entries()) {
    const movement = out.find(({ sourceLine }) => sourceLine === stockLine);
    if (!movement) continue;
    const returned = back.get(index + 1);
    // What goes out is negative.
    const rest = decimal(movement.quantity)
      .times("-1")
      .minus(returned ?? "0");
    if (!returned) whole.push(stockLine);
    else if (rest.gt("0")) {
      const { productId, warehouseId, unitCost } = movement;
      const quantity = toQuantity(rest);
      part.push({ line: `${stockLine}:rest`, productId, warehouseId, reason: "sale_return", quantity, unitCost });
    }
  }
  const products = out.map(({ productId }) => productId);
  await holdProducts(tx, tenantId, products, { includeInactive: true });
  if (whole.length > 0) await reverseStock(hold, source, whole);
  if (part.length > 0) await moveStock(hold, source, part, { alreadyHappened: true });
}

/** Units that came back with the credit notes of a document, by the position of its lines. */
async function returnedWithNotes({ tx, tenantId }: Hold, documentId: string) {
  const sold = alias(salesDocumentLine, "sold");
  const rows = await tx
    .select({ position: sold.position, quantity: sql<string>`sum(${stockMovement.quantity})::text` })
    .from(salesDocument)
    .innerJoin(
      salesDocumentLine,
      and(eq(salesDocumentLine.tenantId, salesDocument.tenantId), eq(salesDocumentLine.documentId, salesDocument.id)),
    )
    .innerJoin(sold, and(eq(sold.tenantId, salesDocumentLine.tenantId), eq(sold.id, salesDocumentLine.affectedLineId)))
    .innerJoin(
      stockMovement,
      and(
        eq(stockMovement.tenantId, salesDocument.tenantId),
        eq(stockMovement.sourceType, "credit_note"),
        eq(stockMovement.sourceId, sql`${salesDocument.id}::text`),
        eq(stockMovement.sourceLine, sql`${salesDocumentLine.position}::text`),
      ),
    )
    .where(
      and(
        eq(salesDocument.tenantId, tenantId),
        eq(salesDocument.affectedId, documentId),
        gt(stockMovement.quantity, "0"),
      ),
    )
    .groupBy(sold.position);
  return new Map(rows.map(({ position, quantity }) => [position, quantity]));
}

async function noteProblem(hold: Hold, id: string, message: string | undefined): Promise<null> {
  const sale = await lockSale(hold, id);
  if (sale?.status !== "void_pending" || message === undefined) {
    if (sale) await changeSale(hold, sale, { documentTriedAt: new Date() });
    return null;
  }
  await keepProblem(hold, sale, "other", message);
  return null;
}

async function keepProblem(hold: Hold, sale: Sale, documentProblem: "document" | "other", message: string) {
  const values = { documentProblem, documentProblemDetail: message, documentTriedAt: new Date() };
  const after = await changeSale(hold, sale, values);
  if (sale.documentProblemDetail === message) return;
  await hold.audit({ action: "register_sale.held", entity: "register_sale", entityId: sale.id, before: sale, after });
}
