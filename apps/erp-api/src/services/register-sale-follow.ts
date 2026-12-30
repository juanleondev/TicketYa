import { type Database, schema } from "@ticketya/erp-db";
import { decimal, toQuantity } from "@ticketya/erp-db/decimal";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { describeError, fail, refusalOf } from "../lib/errors";
import { type SendJob, trySendSoon } from "../lib/send-queue";
import type { Write } from "../lib/write";
import { INVALID_STATUSES, type IssueCreditNoteRequest } from "../schemas/sales-documents";
import type { Bindings } from "../types";
import { hasOpenVoid, issueCreditNote, whatIsLeft } from "./credit-notes";
import { holdProducts } from "./products";
import { recoveredNotesOf } from "./recovered-documents";
import { readItems } from "./register-sale-reads";
import { asSystem, changeSale, type Hold, lockSale, notInTheFuture, type Sale } from "./register-sales";
import { nameOf } from "./sales-documents";
import { moveStock, reverseStock } from "./stock";

const {
  registerSale,
  registerSaleDocument,
  registerSaleLink,
  salesDocument,
  salesDocumentLine,
  salesVoid,
  stockMovement,
  UNRESOLVED_STATUSES,
} = schema;
type DocumentRow = typeof salesDocument.$inferSelect;
type Named = Parameters<typeof nameOf>[0];
type Change = { status: Sale["status"]; job?: SendJob } | null;

/** Sales per run: the scheduled one comes back for the rest. */
const MAX_SALES = 200;

/** Nothing happens to them until someone looks at them. */
const STUCK_STATUSES = ["needs_fix", "conflict"] as const satisfies readonly DocumentRow["status"][];
const isStuck = (status: string) => STUCK_STATUSES.some((stuck) => stuck === status);
const isMoving = (status: DocumentRow["status"]) => !isStuck(status);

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
  const nothingOnItsWay = notExists(
    db
      .select({ id: note.id })
      .from(note)
      .where(
        and(
          eq(note.tenantId, salesDocument.tenantId),
          eq(note.affectedId, salesDocument.id),
          inArray(note.status, UNRESOLVED_STATUSES.filter(isMoving)),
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
          and(
            eq(registerSale.status, "void_pending"),
            or(
              // Someone may have solved it.
              isNotNull(registerSale.documentProblem),
              inArray(salesDocument.status, [...STUCK_STATUSES]),
              and(eq(salesDocument.status, "accepted"), nothingOnItsWay),
            ),
          ),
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
  // One that was issued before the ledger existed, or while it was being deployed.
  await tx
    .insert(registerSaleDocument)
    .values({ tenantId, registerSaleId: sale.id, documentId: document.id })
    .onConflictDoNothing({ target: [registerSaleDocument.tenantId, registerSaleDocument.documentId] });
  const isOver = INVALID_STATUSES.some((status) => status === document.status);
  if (sale.status === "invoiced") return isOver ? issueAgain(hold, sale, document) : null;
  if (isOver) return finishVoid(hold, sale, document);
  if (isStuck(document.status)) return needsSomeone(hold, sale, "Su comprobante", document);
  if (document.status !== "accepted") return onItsWay(hold, sale);
  if (await hasOpenVoid(tx, tenantId, document.id)) {
    const [asked] = await tx
      .select({ status: salesVoid.status })
      .from(salesVoid)
      .where(and(eq(salesVoid.tenantId, tenantId), eq(salesVoid.documentId, document.id)))
      .orderBy(desc(salesVoid.id))
      .limit(1);
    return asked && isStuck(asked.status)
      ? needsSomeone(hold, sale, "La anulación de su comprobante", document)
      : onItsWay(hold, sale);
  }
  return creditRest(hold, sale, document);
}

/** The void goes on by itself: whatever stopped it is solved. */
async function onItsWay(hold: Hold, sale: Sale): Promise<null> {
  if (sale.documentProblem) await changeSale(hold, sale, { documentProblem: null, documentProblemDetail: null });
  return null;
}

async function needsSomeone(hold: Hold, sale: Sale, what: string, document: Named): Promise<null> {
  const message = `${what}, ${nameOf(document)}, tiene un problema con SUNAT. Revísalo en Comprobantes por revisar.`;
  await keepProblem(hold, sale, "document", message);
  return null;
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
    .select()
    .from(salesDocument)
    .where(and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.affectedId, document.id)));
  const stuck = notes.find(({ status }) => isStuck(status));
  if (stuck) return needsSomeone(hold, sale, "Una nota de crédito de su comprobante", stuck);
  if (notes.some(({ status }) => UNRESOLVED_STATUSES.some((unresolved) => unresolved === status))) {
    return onItsWay(hold, sale);
  }
  const { left, untouched } = await whatIsLeft(hold as Write, document);
  // A few céntimos without IGV cannot be credited: see `priceCredits`.
  const rest = left.filter(
    ({ line, quantity, value, igv }) => quantity.gt("0") && value.gt("0") && (line.igvType !== "taxed" || igv.gt("0")),
  );
  if (rest.length === 0) return finishVoid(hold, sale, document);
  // Nobody issued it: it is the one of this void. The same note would end the same, and use up another number.
  if (notes.some(({ status, issuedBy }) => status !== "accepted" && issuedBy === null)) {
    await keepProblem(
      hold,
      sale,
      "document",
      "SUNAT no aceptó la nota de crédito de esta anulación. El dueño debe emitir otra desde el comprobante.",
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
  const had = await recoveredNotesOf(hold, sale.saleNoteId);
  const issued = await issueCreditNote(hold as Write, document.id, input);
  // It took the number of one of them, or the rest was credited by hand before the backup that was restored.
  if (had.length > 0 && !had.some((note) => nameOf(note) === nameOf(issued.document))) {
    const names = had.map((note) => `${nameOf(note)} por S/ ${note.total}`).join(" y ");
    fail(
      409,
      `Esta venta ya tenía notas de crédito hechas en el ERP: ${names}. Emítelas otra vez desde el comprobante.`,
    );
  }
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
  if (back.length === 0) {
    await reverseStock(hold, source);
    return;
  }
  const undone = alias(stockMovement, "undone");
  const out = await tx
    .select({ movement: stockMovement })
    .from(stockMovement)
    .leftJoin(undone, and(eq(undone.tenantId, stockMovement.tenantId), eq(undone.reversesId, stockMovement.id)))
    .where(
      and(
        eq(stockMovement.tenantId, tenantId),
        eq(stockMovement.sourceType, source.type),
        eq(stockMovement.sourceId, source.id),
        isNull(stockMovement.reversesId),
        isNull(undone.id),
      ),
    );
  // A line that was linked moved its goods with one of its links, not always the newest.
  const links = await tx
    .select({ id: registerSaleLink.id, itemId: registerSaleLink.itemId })
    .from(registerSaleLink)
    .where(and(eq(registerSaleLink.tenantId, tenantId), eq(registerSaleLink.saleNoteId, sale.saleNoteId)));
  const itemOf = new Map(links.map(({ id, itemId }) => [id, itemId]));
  // The document has the lines of the sale, in the same order.
  const items = await readItems(tx, tenantId, sale);
  const positions = new Map(items.map(({ id }, index) => [id, index + 1]));
  const whole: string[] = [];
  const part: Parameters<typeof moveStock>[2][number][] = [];
  for (const { movement } of out) {
    const { sourceLine, productId, warehouseId, unitCost } = movement;
    const position = positions.get(itemOf.get(sourceLine) ?? sourceLine);
    const returned = back.find((row) => row.position === position && row.productId === productId)?.quantity;
    if (!returned) {
      whole.push(sourceLine);
      continue;
    }
    // What goes out is negative.
    const rest = decimal(movement.quantity).times("-1").minus(returned);
    if (rest.lte("0")) continue;
    const quantity = toQuantity(rest);
    part.push({ line: `${sourceLine}:rest`, productId, warehouseId, reason: "sale_return", quantity, unitCost });
  }
  const products = out.map(({ movement }) => movement.productId);
  await holdProducts(tx, tenantId, products, { includeInactive: true });
  if (whole.length > 0) await reverseStock(hold, source, whole);
  if (part.length > 0) await moveStock(hold, source, part, { alreadyHappened: true });
}

/** Units that came back with the credit notes of a document, by the position of its lines and product. */
async function returnedWithNotes({ tx, tenantId }: Hold, documentId: string) {
  const sold = alias(salesDocumentLine, "sold");
  return tx
    .select({
      position: sold.position,
      productId: stockMovement.productId,
      quantity: sql<string>`sum(${stockMovement.quantity})::text`,
    })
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
    .groupBy(sold.position, stockMovement.productId);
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
