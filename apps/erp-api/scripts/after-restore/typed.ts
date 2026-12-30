import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Database, schema } from "@ticketya/erp-db";
import { decimal, toAmount, toQuantity } from "@ticketya/erp-db/decimal";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { type AnyPgColumn, alias } from "drizzle-orm/pg-core";
import { decodeXml } from "../../src/einvoicing/sunat/read-xml";
import { systemBranches } from "../../src/lib/branch-access";
import { describeError, fail, refusalOf } from "../../src/lib/errors";
import type { Write } from "../../src/lib/write";
import { createPartyRequestSchema } from "../../src/schemas/parties";
import {
  CREDIT_NOTE_REASONS,
  type CreditNoteReason,
  issueCreditNoteRequestSchema,
  issueSalesDocumentRequestSchema,
} from "../../src/schemas/sales-documents";
import { issueCreditNote, whatIsLeft } from "../../src/services/credit-notes";
import { branchOfSeries } from "../../src/services/document-series";
import { invoicedOf } from "../../src/services/guide-invoicing";
import { createParty } from "../../src/services/parties";
import { paddedCode } from "../../src/services/products";
import { markAsSent } from "../../src/services/recovered-documents";
import { asSystem, type Hold } from "../../src/services/register-sales";
import { issueSalesDocument, MAX_CODE_LENGTH } from "../../src/services/sales-documents";
import { SALES_DOCUMENT } from "../../src/services/sendable";
import { getSentFile } from "../../src/services/sunat-sending";
import { readDocument, type TypedDocument } from "./read-document";

const {
  company,
  despatchGuide,
  despatchGuideLine,
  party,
  product,
  receivable,
  receivableInstalment,
  recoveredDocument,
  registerSale,
  salesDocument,
  salesDocumentLine,
  salesVoid,
  sunatAccount,
} = schema;

/** An XML, and what only the damaged database knows about it. */
export type TypedFile = { name: string; xml: string; known?: Known };
type Known = {
  hash: string;
  tenantId: string;
  /** Others that were signed for the same document, oldest first. SUNAT has `xml`, or may have any of them. */
  older: { xml: string; hash: string }[];
  returnsGoods: boolean;
  exchangeRate: string | null;
  /** Its void had been asked for, and SUNAT had not answered. */
  isBeingVoided: boolean;
  /** Empty when it was paid at once. The XML of a boleta does not say it. */
  instalments: { amount: string; dueDate: string }[];
  /** In the order of the XML. */
  lines: { productId: string | null; guide: { id: string; position: number } | null; credits: number | null }[];
  /** The register sale of the document, or of the one that a credit note credits. `byHand`: a person issued it. */
  sale?: { saleNoteId: string; links: number; byHand: boolean; inConflict: boolean } | undefined;
};
export type Loaded = {
  tenant: string;
  name: string;
  total: string;
  result: "loaded" | "CHECK" | "NOT LOADED";
  note: string;
};
type Outcome = Pick<Loaded, "result" | "note">;

export function readFolder(folder: string): TypedFile[] {
  const names = readdirSync(folder).sort();
  const zip = names.find((name) => /\.zip$/i.test(name));
  if (zip) throw new Error(`Unzip ${zip} first: only XML files are read.`);
  const files = names.filter((name) => /\.xml$/i.test(name));
  if (files.length === 0) throw new Error(`There are no XML files in ${folder}. Those of its subfolders are not read.`);
  return files.map((name) => ({ name, xml: decodeXml(readFileSync(join(folder, name))) }));
}

const SENT = ["accepted", "sending", "processing", "unknown", "pending"];
/** SUNAT may have it, and only its portal can give the file: this database had recovered it without one. */
const WITHOUT_FILE = "The damaged database has no file of it: get it from SUNAT's portal and add it with --files";

/** What is worth telling, and whether someone has to look at the document before going on. */
type Notes = { list: string[]; check: boolean };

/** They ended without being replaced, so their goods and their debt need someone. */
const LEFT: Record<string, string> = {
  rejected: "SUNAT rejected it: issue another one",
  needs_fix: "SUNAT did not take it: issue it again, with a new number",
  conflict:
    "SUNAT has something else under its number: look at it in its portal, and add its file with --files if it is this one",
};
const TYPE_CODES = { factura: "01", boleta: "03", factura_credit_note: "07", boleta_credit_note: "07" };

/** What the damaged database has and the new one does not: the files to load, what cannot be loaded, and what is over. */
export async function filesIn(
  damaged: Database,
  restored: Database,
): Promise<{ files: TypedFile[]; left: Loaded[]; over: string[] }> {
  const { registerSaleDocument, registerSaleLink: link, sunatFile } = schema;
  const numbers = { tenantId: salesDocument.tenantId, series: salesDocument.series, number: salesDocument.number };
  const keyOf = (row: { tenantId: string; series: string; number: number }) =>
    `${row.tenantId} ${row.series}-${row.number}`;
  const here = new Set((await restored.select(numbers).from(salesDocument)).map(keyOf));
  const missing = (await damaged.select({ ...numbers, id: salesDocument.id }).from(salesDocument))
    .filter((row) => !here.has(keyOf(row)))
    .map(({ id }) => id);
  const among = (column: AnyPgColumn) => sql`${column} = any(${sql.param(missing)}::uuid[])`;
  const rows = await damaged
    .select({
      document: salesDocument,
      saleNoteId: registerSale.saleNoteId,
      links: sql<number>`(select count(*)::int from ${link} where ${link.tenantId} = ${registerSale.tenantId}
        and ${link.saleNoteId} = ${registerSale.saleNoteId})`,
    })
    .from(salesDocument)
    .leftJoin(
      registerSaleDocument,
      and(
        eq(registerSaleDocument.tenantId, salesDocument.tenantId),
        eq(registerSaleDocument.documentId, sql`coalesce(${salesDocument.affectedId}, ${salesDocument.id})`),
      ),
    )
    .leftJoin(
      registerSale,
      and(
        eq(registerSale.tenantId, registerSaleDocument.tenantId),
        eq(registerSale.id, registerSaleDocument.registerSaleId),
      ),
    )
    .where(among(salesDocument.id));
  const signed = groupBy(
    await damaged
      .select({ documentId: sunatFile.documentId, xml: sunatFile.xml, hash: sunatFile.hash })
      .from(sunatFile)
      .where(among(sunatFile.documentId))
      .orderBy(sunatFile.id),
  );
  const credited = alias(salesDocumentLine, "credited");
  const lines = groupBy(
    await damaged
      .select({
        documentId: salesDocumentLine.documentId,
        productId: salesDocumentLine.productId,
        guide: { id: despatchGuideLine.guideId, position: despatchGuideLine.position },
        credits: credited.position,
      })
      .from(salesDocumentLine)
      .leftJoin(
        despatchGuideLine,
        and(
          eq(despatchGuideLine.tenantId, salesDocumentLine.tenantId),
          eq(despatchGuideLine.id, salesDocumentLine.guideLineId),
        ),
      )
      .leftJoin(
        credited,
        and(eq(credited.tenantId, salesDocumentLine.tenantId), eq(credited.id, salesDocumentLine.affectedLineId)),
      )
      .where(among(salesDocumentLine.documentId))
      .orderBy(salesDocumentLine.position),
  );
  const instalments = groupBy(
    await damaged
      .select({
        documentId: receivable.documentId,
        amount: receivableInstalment.amount,
        dueDate: receivableInstalment.dueDate,
      })
      .from(receivableInstalment)
      .innerJoin(
        receivable,
        and(
          eq(receivable.tenantId, receivableInstalment.tenantId),
          eq(receivable.id, receivableInstalment.receivableId),
        ),
      )
      .where(among(receivable.documentId))
      .orderBy(receivableInstalment.position),
  );
  const voids = await damaged
    .select({ documentId: salesVoid.documentId, status: salesVoid.status })
    .from(salesVoid)
    .where(among(salesVoid.documentId));
  const beingVoided = new Set(
    voids.filter(({ status }) => status !== "refused" && status !== "late").map(({ documentId }) => documentId),
  );
  const files: TypedFile[] = [];
  const left: Loaded[] = [];
  const over: string[] = [];
  for (const { document, saleNoteId, links } of rows) {
    const own = signed.get(document.id) ?? [];
    const { tenantId, type, series, number, status, movesStock, total } = document;
    const name = `${document.issuerRuc}-${TYPE_CODES[type]}-${series}-${number}`;
    // One that was recovered lost who issued it, and those of a void say so.
    const isOfVoid = document.issuedBy === null && document.reason?.startsWith("Anulación de la venta ") === true;
    const byHand = document.affectedId === null ? document.issuedBy !== null : !isOfVoid;
    const isNote = document.affectedId !== null;
    const inConflict = status === "conflict";
    if (own.length > 0 && (SENT.includes(status) || (inConflict && saleNoteId && !isNote))) {
      // Signed again after a send without an answer: SUNAT may have the first one.
      const { data } =
        own.length > 1 ? await getSentFile(damaged, tenantId, systemBranches(), document.id) : { data: null };
      const last = own.find(({ xml }) => data && xml === new TextDecoder().decode(data)) ?? own.at(-1);
      if (!last) continue;
      const known: Known = {
        ...{ hash: last.hash, tenantId, returnsGoods: movesStock, older: own.filter((one) => one !== last) },
        instalments:
          document.paymentCondition === "credit"
            ? (instalments.get(document.id) ?? []).map(({ amount, dueDate }) => ({ amount, dueDate }))
            : [],
        lines: lines.get(document.id) ?? [],
        exchangeRate: document.exchangeRate,
        isBeingVoided: beingVoided.has(document.id),
        sale: saleNoteId ? { saleNoteId, links, byHand, inConflict } : undefined,
      };
      files.push({ name, xml: last.xml, known });
      continue;
    }
    if (status !== "pending" && SENT.includes(status)) {
      left.push({ tenant: tenantId, name, total, result: "NOT LOADED", note: WITHOUT_FILE });
      continue;
    }
    if (!inConflict) over.push(name);
    // Its sale, or the void of its sale, gets another one by itself.
    if (saleNoteId && !(isNote && byHand) && !inConflict) continue;
    const note = status === "pending" ? "SUNAT never got it: issue it again, with a new number" : LEFT[status];
    if (note) left.push({ tenant: tenantId, name, total, result: "NOT LOADED", note });
  }
  return { files, left, over };
}

function groupBy<T extends { documentId: string | null }>(rows: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const { documentId = null } = row;
    if (documentId) groups.set(documentId, [...(groups.get(documentId) ?? []), row]);
  }
  return groups;
}

/** Undoes what a run without `--apply` did to find out what would happen. */
class DryRun extends Error {
  readonly outcome: Outcome;
  constructor(outcome: Outcome) {
    super("Dry run");
    this.outcome = outcome;
  }
}

/**
 * Issues again, with their number and date, the documents that were typed in the ERP after the copy: their goods leave and
 * their debt is back. SUNAT has them, so each one keeps the file that was signed. Those that are here are left out, and
 * those of register sales come back with their sale.
 */
export async function loadTyped(
  db: Database,
  files: TypedFile[],
  { apply, kept, over = [] }: { apply: boolean; kept: string[]; over?: string[] },
): Promise<Loaded[]> {
  const done: Loaded[] = [];
  const read = new Map<string, { document: TypedDocument; file: TypedFile }>();
  const ended = new Set(over);
  for (const file of files) {
    try {
      const document = readDocument(file.xml, file.known?.hash);
      const name = document.fileName;
      if (file.known) {
        ended.add(name);
        // Two businesses may have the same RUC, and the same numbers.
        read.set(`${file.known.tenantId} ${name}`, { document, file });
      } else if (!ended.has(name)) read.set(name, { document, file });
      else if (over.includes(name)) {
        const note = "The damaged database has it as void, refused or never sent: this file was left out";
        done.push({ tenant: "", name, total: document.total, result: "CHECK", note });
      }
    } catch (error) {
      done.push({
        tenant: file.known?.tenantId ?? "",
        name: file.name,
        total: "",
        result: "NOT LOADED",
        note: (error as Error).message,
      });
    }
  }
  const wrong = kept.find(
    (name) => ![...read.values()].some(({ document }) => document.fileName === name && document.type === "credit_note"),
  );
  if (wrong) throw new Error(`--kept ${wrong}: there is no credit note with that name, like 20123456789-07-FC01-3.`);
  // A credit note goes after what it credits.
  const order = ({ document }: { document: TypedDocument }) =>
    (document.type === "credit_note" ? 1e15 : 0) + document.issuedAt.getTime();
  for (const { document, file } of [...read.values()].sort((a, b) => order(a) - order(b))) {
    let tenant = file.known?.tenantId ?? "";
    const report = (outcome: Outcome) =>
      done.push({ tenant, name: document.fileName, total: document.total, ...outcome });
    try {
      tenant = await ownerOf(db, document, file);
      const outcome = await asSystem(db, tenant, async (hold) => {
        const said = await load(hold, document, file, !kept.includes(document.fileName));
        if (!apply && said) throw new DryRun(said);
        return said;
      });
      if (outcome) report(outcome);
    } catch (error) {
      if (error instanceof DryRun) report(error.outcome);
      else report({ result: "NOT LOADED", note: refusalOf(error) ?? describeError(error) });
    }
  }
  return done;
}

async function ownerOf(db: Database, { issuerRuc }: TypedDocument, { known }: TypedFile): Promise<string> {
  const own = known ? eq(company.tenantId, known.tenantId) : eq(company.ruc, issuerRuc);
  const owners = await db
    .select({ tenantId: company.tenantId, ruc: company.ruc })
    .from(company)
    .where(and(own, isNull(company.deletedAt)));
  const [owner] = owners;
  if (!owner) fail(409, "Its business is not in the copy: create it first");
  if (owners.length > 1) fail(409, "Several businesses have its RUC: only the damaged database says whose it is");
  if (owner.ruc !== issuerRuc) fail(409, "Its business has another RUC here");
  return owner.tenantId;
}

/** What there is to know about it. Null when there is nothing to do. */
async function load(hold: Hold, document: TypedDocument, file: TypedFile, cameBack: boolean): Promise<Outcome | null> {
  const { tx, tenantId } = hold;
  const { series, number } = document;
  const here = and(
    eq(salesDocument.tenantId, tenantId),
    eq(salesDocument.series, series),
    eq(salesDocument.number, number),
  );
  if ((await tx.$count(salesDocument, here)) > 0) return null;
  const [recovered] = await tx
    .select()
    .from(recoveredDocument)
    .where(
      and(
        eq(recoveredDocument.tenantId, tenantId),
        eq(recoveredDocument.series, series),
        eq(recoveredDocument.number, number),
      ),
    );
  const { known } = file;
  if (known?.sale) {
    const credited = document.credits && (await findCredited(hold, document.credits.document));
    // A note that a person issued does not come with its sale.
    if (document.type !== "credit_note" || !known.sale.byHand || credited?.status !== "accepted") {
      return leaveToSale(hold, document, { ...known.sale, isSaved: recovered !== undefined });
    }
  } else if (recovered && document.type !== "credit_note") return null;

  const notes: Notes = { list: [], check: false };
  const issued =
    document.type === "credit_note"
      ? await issueNote(hold, document, known, known?.returnsGoods ?? cameBack, notes)
      : await issueSale(hold, { ...document, type: document.type }, known, notes);
  if (issued.total !== toAmount(document.total) || issued.igv !== toAmount(document.igv)) {
    const sums = (total: string, igv: string) => `${document.currency} ${toAmount(total)} with ${toAmount(igv)} of IGV`;
    fail(409, `It would be ${sums(issued.total, issued.igv)}, and it was ${sums(document.total, document.igv)}`);
  }
  if (recovered) {
    await tx.update(recoveredDocument).set({ documentId: issued.id }).where(eq(recoveredDocument.id, recovered.id));
  }
  const [account] = await tx
    .select({ id: sunatAccount.id })
    .from(sunatAccount)
    .where(and(eq(sunatAccount.tenantId, tenantId), isNull(sunatAccount.deletedAt)));
  for (const { xml, hash } of [...(known?.older ?? []), { xml: file.xml, hash: document.hash }]) {
    const [saved] = await tx
      .insert(schema.sunatFile)
      .values({
        ...{ tenantId, documentId: issued.id, accountId: account?.id ?? null },
        ...{ fileName: document.fileName, xml, hash },
      })
      .returning({ id: schema.sunatFile.id });
    await markAsSent(hold, SALES_DOCUMENT, issued.id, saved?.id);
  }
  await hold.audit({
    action: "sales_document.recovered",
    entity: "sales_document",
    entityId: issued.id,
    before: { status: "pending" },
    after: { status: "unknown", document: `${series}-${number}` },
  });
  return { result: notes.check ? "CHECK" : "loaded", note: notes.list.join(". ") };
}

/** TicketYa had not been told of it, so `after-restore documents` did not see it. A second one would be issued. */
async function leaveToSale(
  { tx, tenantId }: Hold,
  { type, series, number, issuedAt, total }: TypedDocument,
  { saleNoteId, links, byHand, inConflict, isSaved }: NonNullable<Known["sale"]> & { isSaved: boolean },
): Promise<Outcome> {
  const isNote = type === "credit_note";
  const [sale] = await tx
    .select({
      documentId: registerSale.documentId,
      status: registerSale.status,
      problem: registerSale.documentProblem,
    })
    .from(registerSale)
    .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.saleNoteId, saleNoteId)));
  if (isSaved) {
    // TicketYa may have known an older state of it.
    const own = and(eq(recoveredDocument.series, series), eq(recoveredDocument.number, number));
    await tx
      .update(recoveredDocument)
      .set({ problem: null, inConflict })
      .where(and(eq(recoveredDocument.tenantId, tenantId), own, isNull(recoveredDocument.documentId)));
  } else {
    await tx.insert(recoveredDocument).values({
      ...{ tenantId, saleNoteId, series, number, issuedAt, links, inConflict, total: toAmount(total) },
      type: isNote ? (series.startsWith("F") ? "factura_credit_note" : "boleta_credit_note") : type,
    });
  }
  const check = (note: string): Outcome => ({ result: "CHECK", note });
  if (isNote && byHand) return check("Its sale comes first: open the ERP, wait for SUNAT and run this again");
  if (!isNote && sale?.status === "voided")
    return check("In the copy its register sale is void, without this document");
  if (!isNote && sale?.documentId) return check("In the copy its register sale has another document");
  if (inConflict)
    return check("SUNAT has something else under its number: its sale gets it again, still to be looked at");
  if (byHand) {
    return check("A person issued it: if it was for another customer than its sale, issue it from Ventas de caja");
  }
  // Nothing tries it again by itself.
  if (!isNote && sale?.problem && sale.problem !== "other") {
    return check("Of a register sale that waits for a person: issue it from Ventas de caja, and it keeps its number");
  }
  return { result: "loaded", note: "Of a register sale, which gets it again" };
}

const findCredited = async ({ tx, tenantId }: Hold, name: string) => {
  const [series = "", number = ""] = name.split("-");
  const own = and(eq(salesDocument.series, series), eq(salesDocument.number, Number(number)));
  const [credited] = await tx
    .select()
    .from(salesDocument)
    .where(and(eq(salesDocument.tenantId, tenantId), own));
  return credited;
};

type Sale = TypedDocument & { type: "factura" | "boleta" };

async function issueSale(hold: Hold, document: Sale, known: Known | undefined, notes: Notes) {
  const { type, series, number, issuedAt, currency, customer } = document;
  const branchId = await branchOfSeries(hold, series);
  if (!branchId) fail(409, `The series ${series} is missing: create it first`);
  const sources = known ? await knownSources(hold, document, known) : await guessSources(hold, document, notes);
  for (const name of document.guides) {
    if (!(await findGuide(hold, name)))
      notes.list.push(`Guide ${name} is not here: its goods leave with this document`);
  }
  const lines = [];
  for (const [index, { code, description, unit, quantity, unitPrice, igvType }] of document.lines.entries()) {
    const { productId, guide } = sources[index] ?? {};
    const igvHere = productId ? await igvOf(hold, productId) : "taxed";
    if (igvHere !== igvType) {
      const what = `"${description}" (${code ?? "without code"}) was sold as ${igvType}`;
      fail(
        409,
        productId ? `${what} and here it is ${igvHere}: correct the product` : `${what}: create the product first`,
      );
    }
    if (!productId && !guide) {
      notes.list.push(code ? `Product ${code} is missing: free text, no stock` : `"${description}" is free text`);
    }
    lines.push({ description, quantity, unitPrice, ...(guide ? { guide } : productId ? { productId } : { unit }) });
  }
  const instalments = known?.instalments ?? document.instalments;
  if (instalments.length === 0) {
    const isSure = known || type === "factura";
    notes.list.push(isSure ? "Paid at once, method unknown" : "Taken as paid, method unknown: a boleta does not say");
  }
  const input = issueSalesDocumentRequestSchema.safeParse({
    ...{ branchId, type, currency, lines },
    customerId: customer && (await findOrAddCustomer(hold, customer)),
    payment:
      instalments.length > 0
        ? { condition: "credit", instalments }
        : { condition: "cash", payments: [{ method: "other" }] },
  });
  if (!input.success) fail(409, `The ERP cannot issue it: ${paths(input.error)}`);
  const issued = await issueSalesDocument(hold as Write, input.data, {
    soldAt: issuedAt,
    given: { series, number, issuedAt },
  });
  const { exchangeRate, issueDate } = issued.document;
  const rate = known?.exchangeRate;
  if (rate ? exchangeRate === null || !decimal(exchangeRate).eq(rate) : issued.notice) {
    fail(
      409,
      `Register the exchange rate of ${issueDate} first${rate ? `: it was issued with ${rate} (selling)` : ""}`,
    );
  }
  if (known?.isBeingVoided) {
    notes.check = true;
    notes.list.push("Its void had been asked for: void it again");
  }
  const { name } = issued.document.customer ?? {};
  if (customer && name !== customer.name) notes.list.push(`Here its customer is called "${name}"`);
  return issued.document;
}

type Source = { productId?: string | null | undefined; guide?: { id: string; position: number } };

/** What each line sold, as the damaged database says: the products and guides that are here have the same id. */
async function knownSources(hold: Hold, document: Sale, { lines }: Known): Promise<Source[]> {
  const { tx, tenantId } = hold;
  const sources: Source[] = [];
  for (const [index, { productId, guide }] of lines.entries()) {
    const own = and(eq(product.tenantId, tenantId), eq(product.id, productId ?? ""));
    const isHere = productId !== null && (await tx.$count(product, own)) > 0;
    const itsGuide = guide && and(eq(despatchGuide.tenantId, tenantId), eq(despatchGuide.id, guide.id));
    const left = itsGuide && (await tx.$count(despatchGuide, itsGuide)) > 0;
    // One that was created again has another id.
    const { code, description } = document.lines[index] ?? {};
    const again = !isHere && code && description ? await findProduct(hold, code, description) : undefined;
    sources.push({ productId: isHere ? productId : again, ...(left && { guide }) });
  }
  return sources;
}

/** From a file, by code and description. What a guide took out goes first where the whole quantity is the same. */
async function guessSources(hold: Hold, { lines, guides }: Sale, notes: Notes): Promise<Source[]> {
  const { tx, tenantId } = hold;
  const sources = new Map<number, Source>();
  const sent = [];
  for (const name of guides) {
    const guide = await findGuide(hold, name);
    if (!guide) continue;
    const own = and(eq(despatchGuideLine.tenantId, tenantId), eq(despatchGuideLine.guideId, guide.id));
    const rows = await tx.select().from(despatchGuideLine).where(own).orderBy(despatchGuideLine.position);
    const ids = rows.map(({ id }) => id);
    const invoiced = await invoicedOf(tx, tenantId, ids);
    sent.push(
      ...rows.map((row) => ({
        ...row,
        name,
        used: false,
        left: decimal(row.quantity).minus(invoiced.get(row.id) ?? "0"),
      })),
    );
  }
  for (const isWhole of [true, false]) {
    for (const [index, { code, description, quantity }] of lines.entries()) {
      if (sources.has(index)) continue;
      const line = sent.find(
        (one) =>
          one.code === code &&
          one.description === description &&
          (isWhole ? one.left.eq(quantity) : one.left.gte(quantity)),
      );
      if (!line) continue;
      line.used = true;
      line.left = line.left.minus(quantity);
      sources.set(index, { productId: line.productId, guide: { id: line.guideId, position: line.position } });
    }
  }
  // The description of the document may be another.
  if (sources.size < lines.length && sent.some(({ left, used }) => !used && left.gt("0"))) {
    notes.check = true;
    notes.list.push("Lines of its guides were not found in it: look at the stock of its products");
  }
  const found: Source[] = [];
  for (const [index, { code, description }] of lines.entries()) {
    found.push(sources.get(index) ?? { productId: code && (await findProduct(hold, code, description)) });
  }
  return found;
}

async function findGuide({ tx, tenantId }: Hold, name: string) {
  const [series = "", number = ""] = name.split("-");
  const own = and(eq(despatchGuide.series, series), eq(despatchGuide.number, Number(number)));
  const [guide] = await tx
    .select({ id: despatchGuide.id })
    .from(despatchGuide)
    .where(and(eq(despatchGuide.tenantId, tenantId), own));
  return guide;
}

async function igvOf({ tx, tenantId }: Hold, id: string) {
  const [row] = await tx
    .select({ igvType: product.igvType })
    .from(product)
    .where(and(eq(product.tenantId, tenantId), eq(product.id, id)));
  return row?.igvType ?? "taxed";
}

async function issueNote(
  hold: Hold,
  document: TypedDocument,
  known: Known | undefined,
  returnsGoods: boolean,
  notes: Notes,
) {
  const { tx, tenantId } = hold;
  const { series, number, issuedAt, credits } = document;
  if (!credits) fail(409, "It does not say what it credits");
  const affected = await findCredited(hold, credits.document);
  if (affected?.status !== "accepted") {
    fail(409, `${credits.document} is not accepted here yet: open the ERP, wait for SUNAT and run this again`);
  }
  const reason = CREDIT_NOTE_REASONS[credits.reasonCode as CreditNoteReason];
  if (!reason) fail(409, `The ERP does not issue notes with the reason ${credits.reasonCode}`);
  const goods = reason.goods && returnsGoods;
  if (reason.goods) notes.list.push(goods ? "Its goods come back" : "Its goods do not come back");
  const base = { reasonCode: credits.reasonCode, reason: credits.reason, returnsGoods: goods };
  let lines: { position: number; quantity?: string; amount?: string }[] | undefined;
  if (reason.credits !== "all") {
    const sold = await tx
      .select()
      .from(salesDocumentLine)
      .where(and(eq(salesDocumentLine.tenantId, tenantId), eq(salesDocumentLine.documentId, affected.id)))
      .orderBy(salesDocumentLine.position);
    const free = new Set(sold);
    const { left } = await whatIsLeft(hold as Write, affected);
    const leftOf = (id: string) => left.find((one) => one.line.id === id)?.quantity ?? decimal("0");
    lines = document.lines.map((line, index) => {
      // One that came back as free text lost its code.
      const same = [...free].filter(
        ({ id, code, description }) =>
          (code === line.code || code === null) &&
          description === line.description &&
          (reason.credits === "amount" || leftOf(id).gte(line.quantity)),
      );
      const far = ({ unitPrice }: (typeof sold)[number]) => decimal(unitPrice).minus(line.unitPrice).abs();
      const position = known?.lines[index]?.credits;
      const mine = position
        ? sold.find((one) => one.position === position)
        : same.sort((a, b) => far(a).cmp(far(b)))[0];
      if (!mine) fail(409, `${credits.document} has no line of "${line.description}" with ${line.quantity} left`);
      if (!position && same.length > 1 && reason.credits === "amount") {
        notes.check = true;
        notes.list.push(`"${line.description}" is several times in ${credits.document}: look at which one it lowered`);
      }
      free.delete(mine);
      return reason.credits === "amount"
        ? { position: mine.position, amount: line.total }
        : { position: mine.position, quantity: decimal(toQuantity(line.quantity)).toFixed() };
    });
  }
  const input = issueCreditNoteRequestSchema.safeParse({ ...base, ...(lines && { lines }) });
  if (!input.success) fail(409, `The ERP cannot issue it: ${paths(input.error)}`);
  const issued = await issueCreditNote(hold as Write, affected.id, input.data, { series, number, issuedAt });
  return issued.document;
}

/** Only where, because the values could be personal data. */
const paths = ({ issues }: { issues: { path: PropertyKey[] }[] }) =>
  issues.map(({ path }) => path.join(".")).join(", ");

/**
 * Documents print the SKU, or else the internal code with its zeros. The code of a product that was lost is given again
 * to another one, so it counts only with the same name.
 */
async function findProduct({ tx, tenantId }: Hold, code: string, name: string): Promise<string | undefined> {
  const isCode = /^\d{6,9}$/.test(code) && paddedCode(Number(code)) === code;
  const byCode = isCode
    ? and(
        eq(product.code, Number(code)),
        or(isNull(product.sku), gt(sql`length(${product.sku})`, MAX_CODE_LENGTH)),
        eq(product.name, name),
      )
    : undefined;
  const rows = await tx
    .select({ id: product.id, active: product.active, deletedAt: product.deletedAt })
    .from(product)
    .where(and(eq(product.tenantId, tenantId), or(eq(product.sku, code), byCode)))
    .orderBy(product.id);
  // An old product may keep the SKU that its replacement uses now.
  const rank = ({ active, deletedAt }: (typeof rows)[number]) => (deletedAt ? 0 : 2) + (active ? 1 : 0);
  return rows.sort((a, b) => rank(b) - rank(a))[0]?.id;
}

async function findOrAddCustomer(hold: Hold, customer: NonNullable<TypedDocument["customer"]>): Promise<string> {
  const { docType, docNumber, name, address } = customer;
  const [known] = await hold.tx
    .select({ id: party.id })
    .from(party)
    .where(
      and(
        eq(party.tenantId, hold.tenantId),
        eq(party.docType, docType),
        eq(party.docNumber, docNumber),
        isNull(party.deletedAt),
      ),
    );
  if (known) return known.id;
  const input = createPartyRequestSchema.safeParse({
    ...{ docType, docNumber, name, isCustomer: true },
    ...(address && { address }),
  });
  if (!input.success) fail(409, `Its customer cannot be registered: ${paths(input.error)}`);
  return (await createParty(hold as Write, ["owner"], input.data)).id;
}
