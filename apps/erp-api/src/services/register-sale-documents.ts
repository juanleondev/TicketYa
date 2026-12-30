import type { SaleIssuedV1 } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/erp-db";
import { centsToAmount, decimal, toAmount, toQuantity, toUnitPrice } from "@ticketya/erp-db/decimal";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { systemBranches } from "../lib/branch-access";
import { AmountError, describeError, fail, refusalOf } from "../lib/errors";
import type { SendJob } from "../lib/send-queue";
import type { Write } from "../lib/write";
import { createPartyRequestSchema } from "../schemas/parties";
import type { InvoiceRegisterSaleRequest, RegisterSale } from "../schemas/register-sales";
import {
  ANONYMOUS_LIMIT,
  INVALID_STATUSES,
  type IssueSalesDocumentRequest,
  issueSalesDocumentRequestSchema,
} from "../schemas/sales-documents";
import { branchOfSeries } from "./document-series";
import { createParty } from "./parties";
import { endRecovered, type Recovered, recoveredOf, takeRecovered } from "./recovered-documents";
import { findMessage, getRegisterSale, readItems, SALE_NOT_FOUND } from "./register-sale-reads";
import { asSystem, changeSale, type Hold, lockSale, notInTheFuture, type Sale } from "./register-sales";
import { holdCustomer, issueSalesDocument } from "./sales-documents";

const { party, registerSale, registerSaleDocument, salesDocument } = schema;
type Problem = NonNullable<Sale["documentProblem"]>;
type DocumentType = NonNullable<Sale["requestedDocument"]>;

/** Why a sale cannot have its document, in words for the user. */
class SaleProblem extends Error {
  readonly problem: Problem;
  constructor(problem: Problem, message: string) {
    super(message);
    this.problem = problem;
  }
}

/** Sales per run: the scheduled one comes back for the rest. */
const MAX_SALES = 200;

/**
 * Issues the documents that the customers asked for at the register, each one in its own transaction. What cannot
 * be issued keeps its reason in the sale and stops no other. Returns what is ready for SUNAT.
 *
 * Without `saleNoteIds`, all those pending: never tried, or stopped by something that may have been fixed since,
 * such as a series. A wrong customer or amount does not fix itself, so those wait for `invoiceSale`.
 */
export async function issueRequestedDocuments(
  db: Database,
  { tenantId, saleNoteIds }: { tenantId?: string; saleNoteIds?: string[] } = {},
): Promise<SendJob[]> {
  if (saleNoteIds?.length === 0) return [];
  // One of each business in turn, and in each those that keep failing last: they never take the place of the others.
  const tried = sql`${registerSale.documentTriedAt} asc nulls first`;
  const turn = sql`row_number() over (partition by ${registerSale.tenantId} order by ${tried}, ${registerSale.soldAt})`;
  const pending = await db
    .select({ id: registerSale.id, tenantId: registerSale.tenantId })
    .from(registerSale)
    .where(
      and(
        eq(registerSale.status, "to_invoice"),
        isNotNull(registerSale.requestedDocument),
        or(isNull(registerSale.documentProblem), eq(registerSale.documentProblem, "other")),
        tenantId ? eq(registerSale.tenantId, tenantId) : undefined,
        saleNoteIds ? inArray(registerSale.saleNoteId, saleNoteIds) : undefined,
      ),
    )
    .orderBy(turn, tried, asc(registerSale.soldAt))
    .limit(MAX_SALES);
  const jobs: SendJob[] = [];
  for (const sale of pending) {
    try {
      const documentId = await tryToIssue(db, sale);
      if (documentId) jobs.push({ tenantId: sale.tenantId, documentId });
    } catch (error) {
      // Not something about the sale, such as a database that is down: it stays pending as it was.
      console.error(`The document of register sale ${sale.id} was left for the next run: ${describeError(error)}`);
      await db
        .update(registerSale)
        .set({ documentTriedAt: new Date() })
        .where(and(eq(registerSale.tenantId, sale.tenantId), eq(registerSale.id, sale.id)))
        .catch(() => console.error("Nor could its try be saved"));
    }
  }
  return jobs;
}

/** Of one that a run found waiting. Null when it does not wait any more, or could not be issued. */
export async function tryToIssue(
  db: Database,
  { id, tenantId }: { id: string; tenantId: string },
): Promise<string | null> {
  try {
    return await asSystem(db, tenantId, async (hold) => {
      const sale = await lockSale(hold, id);
      // Voided or issued meanwhile. The lock is what keeps a sale from having two documents, or one after its void.
      if (sale?.status !== "to_invoice" || !sale.requestedDocument) return null;
      // Issued, rejected and open again meanwhile: with the same data it would end the same.
      if (sale.documentProblem && sale.documentProblem !== "other") return null;
      const { given, problem } = await recoveredOf(hold, sale.saleNoteId);
      if (problem) throw new SaleProblem("document", problem);
      if (given) await assertSameTaxes(hold, sale, given);
      // Somebody had changed what the customer asked for.
      return issueFor(hold, sale, { type: given?.type ?? sale.requestedDocument });
    });
  } catch (error) {
    const message = error instanceof SaleProblem ? error.message : refusalOf(error);
    if (message === undefined) throw error;
    // Nothing of the attempt was saved, not even its number.
    const problem = error instanceof SaleProblem ? error.problem : error instanceof AmountError ? "amounts" : "other";
    await noteProblem(db, tenantId, id, problem, message);
    return null;
  }
}

async function noteProblem(db: Database, tenantId: string, id: string, documentProblem: Problem, message: string) {
  await asSystem(db, tenantId, async (hold) => {
    const before = await lockSale(hold, id);
    if (before?.status !== "to_invoice") return;
    const reason = { documentProblem, documentProblemDetail: message };
    const after = await changeSale(hold, before, { ...reason, documentTriedAt: new Date() });
    if (before.documentProblemDetail === message) return;
    await hold.audit({ action: "register_sale.held", entity: "register_sale", entityId: id, before, after });
  });
}

/** SUNAT already has the document, so its IGV cannot change with what is missing here after restoring a backup. */
async function assertSameTaxes(hold: Hold, sale: Sale, { links, issuedAt }: Recovered): Promise<void> {
  const { registerSaleLink: link } = schema;
  const own = and(eq(link.tenantId, hold.tenantId), eq(link.saleNoteId, sale.saleNoteId));
  // It is tried again when they come.
  if ((await hold.tx.$count(link, own)) < links) throw new Error("Links of its lines are still on their way");
  const items = await readItems(hold.tx, hold.tenantId, sale, issuedAt);
  const unknown = items.find(({ problem }) => problem === "unknown_product");
  if (!unknown) return;
  throw new SaleProblem(
    "document",
    `"${unknown.description}" no está en el respaldo que se restauró. Si se vendió con IGV, emite el comprobante desde aquí para el mismo cliente y conserva su número. Si no, saldría distinto al que tiene SUNAT: revísalo antes con tu contador.`,
  );
}

/**
 * The void of a sale that had a document before the backup that was restored: the document comes first, or the goods
 * would come back while SUNAT has it. Throws when it cannot be issued yet, so that the void is tried again later.
 */
export async function recoverBeforeVoid(db: Database, tenantId: string, saleNoteId: string): Promise<SendJob[]> {
  const { given, problem } = await recoveredOf({ tx: db, tenantId }, saleNoteId);
  if (!given && !problem) return [];
  const [row] = await db
    .select({ sale: registerSale, status: salesDocument.status })
    .from(registerSale)
    .leftJoin(
      salesDocument,
      and(eq(salesDocument.tenantId, registerSale.tenantId), eq(salesDocument.id, registerSale.documentId)),
    )
    .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.saleNoteId, saleNoteId)));
  const sale = row?.sale;
  if (sale?.voidedAt) return [];
  if (!given) {
    // SUNAT has it as voided or refused, and here it stands: the void would send a credit note of it.
    const stands = row?.status && !INVALID_STATUSES.some((status) => status === row.status);
    if (stands) throw new Error(`The void of sale ${saleNoteId} waits until its document is closed or voided here`);
    return [];
  }
  // Another document in the copy, which is over: the sale gets this one when someone closes it.
  const documentId = sale && !sale.documentId ? await tryToIssue(db, sale) : null;
  if (!documentId) throw new Error(`The void of sale ${saleNoteId} waits for ${given.series}-${given.number}`);
  return [{ tenantId, documentId }];
}

/**
 * Someone issues a document that was waiting: as the customer asked, or with another type or customer when what the
 * seller typed was wrong. Returns the document to send as well.
 */
export async function invoiceSale(
  w: Write,
  id: string,
  input: InvoiceRegisterSaleRequest,
): Promise<{ sale: RegisterSale; documentId: string }> {
  const sale = await lockSale(w, id);
  if (!sale?.branchId) {
    // Without a branch only who reads all of them knows that it exists.
    if (sale && w.branches.scope.read === "all") fail(409, "Esta venta todavía no está en una sucursal.");
    fail(404, SALE_NOT_FOUND);
  }
  w.branches.assertCanWrite(sale.branchId, SALE_NOT_FOUND);
  if (sale.documentId) fail(409, "Esta venta ya tiene comprobante.");
  if (sale.status !== "to_invoice") fail(409, "Esta venta está anulada.");
  if (!sale.requestedDocument) fail(409, "En esta venta no se pidió comprobante.");
  // Chosen now, so it cannot be one that was deleted, as when the sale itself brings it.
  if (input.customerId) await holdCustomer(w, input.customerId, false);
  try {
    const documentId = await issueFor(w, sale, { ...input, type: input.type ?? sale.requestedDocument });
    return { sale: await getRegisterSale(w.tx, w.tenantId, w.branches, id), documentId };
  } catch (error) {
    if (error instanceof SaleProblem) fail(409, error.message);
    throw error;
  }
}

/** Issues the document of a locked sale and links them. Its goods already left, so it moves no stock. */
async function issueFor(
  hold: Hold,
  before: Sale,
  { type, customerId }: { type: DocumentType; customerId?: string | null | undefined },
): Promise<string> {
  // One that did not stand keeps its number, and the sale gets another.
  const { given } = await recoveredOf(hold, before.saleNoteId);
  if (given && given.type !== type) {
    throw new SaleProblem(
      "document",
      `Esta venta ya tiene la ${given.type} ${given.series}-${given.number}. Emítela así.`,
    );
  }
  // Whoever issues it may write in the branch of the sale. The one of the series is another if its store changed since then.
  const branches = given ? systemBranches() : hold.branches;
  const data = await findMessage(hold.tx, hold.tenantId, before.saleNoteId);
  if (!data || !before.branchId || !before.soldAt || !before.total) throw new Error("The sale is not complete");
  const input = issueSalesDocumentRequestSchema.safeParse({
    branchId: (given && (await branchOfSeries(hold, given.series))) ?? before.branchId,
    type,
    customerId: customerId === undefined ? await findOrAddCustomer(hold, type, data) : customerId,
    lines: await linesOf(hold, before, data, given?.issuedAt),
    payment: {
      condition: "cash",
      payments: data.payments
        .filter(({ amount }) => amount > 0)
        .map(({ kind, amount, reference }) => ({
          method: kind,
          amount: centsToAmount(amount),
          reference: reference?.trim() || undefined,
        })),
    },
  });
  if (!input.success) {
    // Only the paths: the values could be personal data.
    console.error(
      `Register sale ${before.id} is not a document: ${input.error.issues.map(({ path }) => path.join("."))}`,
    );
    throw new SaleProblem("amounts", "Los datos de esta venta no sirven para un comprobante. Revisa sus ítems.");
  }
  // The user of the system is nobody: `issued_by` and the audit log keep it empty.
  const { document } = await issueSalesDocument({ ...hold, branches } as Write, input.data, {
    soldAt: notInTheFuture(before.soldAt),
    movesStock: false,
    ...(given && { given }),
  });
  if (document.total !== before.total) {
    throw new SaleProblem(
      "amounts",
      `El comprobante saldría por S/ ${document.total} y la venta fue de S/ ${before.total}.`,
    );
  }
  if (given && document.total !== given.total) {
    throw new SaleProblem(
      "amounts",
      `El comprobante saldría por S/ ${document.total} y ${given.series}-${given.number} fue de S/ ${given.total}.`,
    );
  }
  await endRecovered(hold, before.saleNoteId, document.id);
  if (given) await takeRecovered(hold, given, document.id);
  await hold.tx
    .insert(registerSaleDocument)
    .values({ tenantId: hold.tenantId, registerSaleId: before.id, documentId: document.id });
  const after = await changeSale(hold, before, {
    status: "invoiced",
    documentId: document.id,
    documentProblem: null,
    documentProblemDetail: null,
    documentTriedAt: new Date(),
  });
  await hold.audit({
    action: "register_sale.invoiced",
    entity: "register_sale",
    entityId: before.id,
    before,
    after: { ...after, document: `${document.series}-${document.number}` },
  });
  return document.id;
}

const DOCUMENT_NAMES = { ruc: "RUC", dni: "DNI", ce: "carné de extranjería", passport: "pasaporte" } as const;

/** The customer as the seller typed it, registering it when it is new. Null for a boleta without a document. */
async function findOrAddCustomer(hold: Hold, type: DocumentType, data: SaleIssuedV1): Promise<string | null> {
  const wrong = (message: string) => new SaleProblem("customer", message);
  const { docType, docNumber, name } = data.customer ?? { docType: null, docNumber: null, name: null };
  if (type === "factura" && docType !== "ruc") throw wrong("Para una factura falta el RUC del cliente.");
  if (!docType || !docNumber?.trim()) {
    if (docType || docNumber?.trim()) throw wrong("El documento del cliente está incompleto.");
    if (decimal(centsToAmount(data.total)).gt(ANONYMOUS_LIMIT)) {
      throw wrong(`Una boleta de más de S/ ${ANONYMOUS_LIMIT} necesita el documento y el nombre del cliente.`);
    }
    return null;
  }
  const number = docNumber.trim().toUpperCase();
  const find = async () => {
    const [row] = await hold.tx
      .select({ id: party.id })
      .from(party)
      .where(
        and(
          eq(party.tenantId, hold.tenantId),
          eq(party.docType, docType),
          eq(party.docNumber, number),
          isNull(party.deletedAt),
        ),
      );
    return row?.id;
  };
  const known = await find();
  if (known) return known;
  const added = createPartyRequestSchema.safeParse({ docType, docNumber: number, name: name ?? "", isCustomer: true });
  if (!added.success) {
    const isName = added.error.issues.some(({ path }) => path[0] === "name");
    throw wrong(isName ? "Falta el nombre del cliente." : `El ${DOCUMENT_NAMES[docType]} del cliente no es válido.`);
  }
  // SUNAT refuses shorter names.
  if (added.data.name.length < 3) throw wrong("El nombre del cliente es demasiado corto para SUNAT.");
  try {
    // In a savepoint: another sale of the same new customer may add it first.
    return await hold.tx.transaction(async (tx) => (await createParty({ ...hold, tx } as Write, [], added.data)).id);
  } catch (error) {
    const other = refusalOf(error) === undefined ? undefined : await find();
    if (other) return other;
    throw error;
  }
}

/**
 * The lines at the price that was really paid for each unit: a document has no discounts yet, so those of the line
 * and its part of the one of the sale are taken off. Quantity by price gives back the exact amount of the line.
 */
async function linesOf(
  hold: Hold,
  sale: Sale,
  data: SaleIssuedV1,
  /** When it already had its document: what was linked later is free text in it. */
  issuedAt?: Date | null,
): Promise<IssueSalesDocumentRequest["lines"]> {
  if (!data.pricesIncludeIgv) {
    throw new SaleProblem(
      "amounts",
      "Los precios de esta venta no incluyen IGV, y el comprobante saldría por otro total.",
    );
  }
  const items = await readItems(hold.tx, hold.tenantId, sale, issuedAt);
  const products = new Map(items.map(({ id, productId }) => [id, productId]));
  const totals = spreadDiscount(
    data.items.map(({ total }) => total),
    data.discount,
  );
  return data.items.map(({ id, description, quantity }, index) => {
    const total = centsToAmount(totals[index] ?? 0);
    if (decimal(total).lte("0")) {
      throw new SaleProblem("amounts", `La línea ${index + 1} quedó en S/ 0.00, y un comprobante no puede tenerla.`);
    }
    // As in the stock: the sum of the register may end in 1.1400000000000001.
    const units = decimal(toQuantity(String(quantity)));
    const unitPrice = toUnitPrice(decimal(total).div(units));
    if (toAmount(units.times(decimal(unitPrice))) !== total) {
      throw new SaleProblem("amounts", `El precio de la línea ${index + 1} no da el importe que se cobró.`);
    }
    const productId = products.get(id.toLowerCase());
    return { ...(productId && { productId }), description, quantity: units.toFixed(), unitPrice };
  });
}

/** Takes a discount off the lines, in céntimos and in proportion to each. The céntimos left go to the largest remainders. */
export function spreadDiscount(totals: readonly number[], discount: number): number[] {
  const all = totals.reduce((sum, total) => sum + total, 0);
  if (discount === 0 || all === 0) return [...totals];
  // `BigInt`, because the product of two amounts in céntimos may not fit in a number.
  const parts = totals.map((total, index) => {
    const exact = BigInt(total) * BigInt(discount);
    return { index, share: Number(exact / BigInt(all)), rest: Number(exact % BigInt(all)) };
  });
  let left = discount - parts.reduce((sum, { share }) => sum + share, 0);
  for (const part of [...parts].sort((a, b) => b.rest - a.rest || a.index - b.index)) {
    if (left === 0) break;
    part.share++;
    left--;
  }
  return totals.map((total, index) => total - (parts[index]?.share ?? 0));
}
