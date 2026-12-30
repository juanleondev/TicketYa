import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Database, schema } from "@ticketya/erp-db";
import { decimal, toAmount, toQuantity } from "@ticketya/erp-db/decimal";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { decodeXml } from "../../src/einvoicing/sunat/read-xml";
import { describeError, fail, refusalOf } from "../../src/lib/errors";
import type { Write } from "../../src/lib/write";
import { createPartyRequestSchema } from "../../src/schemas/parties";
import {
  CREDIT_NOTE_REASONS,
  type CreditNoteReason,
  issueCreditNoteRequestSchema,
  issueSalesDocumentRequestSchema,
} from "../../src/schemas/sales-documents";
import { issueCreditNote } from "../../src/services/credit-notes";
import { branchOfSeries } from "../../src/services/document-series";
import { createParty } from "../../src/services/parties";
import { paddedCode } from "../../src/services/products";
import { markAsSent } from "../../src/services/recovered-documents";
import { asSystem, type Hold } from "../../src/services/register-sales";
import { issueSalesDocument } from "../../src/services/sales-documents";
import { SALES_DOCUMENT } from "../../src/services/sendable";
import { readDocument, type TypedDocument } from "./read-document";

const {
  company,
  despatchGuide,
  despatchGuideLine,
  party,
  product,
  recoveredDocument,
  registerSale,
  salesDocument,
  salesDocumentLine,
  sunatAccount,
} = schema;

/** An XML, and what only the damaged database knows about it. */
export type TypedFile = {
  name: string;
  xml: string;
  hash?: string;
  tenantId?: string;
  returnsGoods?: boolean;
  /** The register sale of the document, or of the one that a credit note credits. `byHand`: a note that a person issued. */
  sale?: { saleNoteId: string; links: number; byHand: boolean } | undefined;
};
export type Loaded = { name: string; total: string; result: "loaded" | "CHECK" | "NOT LOADED"; note: string };
type Outcome = Pick<Loaded, "result" | "note">;

export function readFolder(folder: string): TypedFile[] {
  const names = readdirSync(folder).sort();
  const zip = names.find((name) => /\.zip$/i.test(name));
  if (zip) throw new Error(`Unzip ${zip} first: only XML files are read.`);
  return names
    .filter((name) => /\.xml$/i.test(name))
    .map((name) => ({ name, xml: decodeXml(readFileSync(join(folder, name))) }));
}

const SENT = ["accepted", "sending", "processing", "unknown", "pending"];
/** They ended without being replaced, so their goods and their debt need someone. */
const LEFT: Record<string, string> = {
  rejected: "SUNAT rejected it: issue another one",
  needs_fix: "SUNAT did not take it: issue it again, with a new number",
  conflict: "SUNAT has something else under its number: look at it in its portal",
};
const TYPE_CODES = { factura: "01", boleta: "03", factura_credit_note: "07", boleta_credit_note: "07" };

/** What the damaged database has and the new one does not: the files to load, and what cannot be loaded. */
export async function filesIn(damaged: Database, restored: Database): Promise<{ files: TypedFile[]; left: Loaded[] }> {
  const { registerSaleDocument, registerSaleLink: link, sunatFile } = schema;
  const numbers = { tenantId: salesDocument.tenantId, series: salesDocument.series, number: salesDocument.number };
  const keyOf = (row: { tenantId: string; series: string; number: number }) =>
    `${row.tenantId} ${row.series}-${row.number}`;
  const here = new Set((await restored.select(numbers).from(salesDocument)).map(keyOf));
  const missing = (await damaged.select({ ...numbers, id: salesDocument.id }).from(salesDocument))
    .filter((row) => !here.has(keyOf(row)))
    .map(({ id }) => id);
  const rows = await damaged
    .selectDistinctOn([salesDocument.id], {
      document: salesDocument,
      file: { xml: sunatFile.xml, hash: sunatFile.hash },
      saleNoteId: registerSale.saleNoteId,
      links: sql<number>`(select count(*)::int from ${link} where ${link.tenantId} = ${registerSale.tenantId}
        and ${link.saleNoteId} = ${registerSale.saleNoteId})`,
    })
    .from(salesDocument)
    .leftJoin(
      sunatFile,
      and(eq(sunatFile.tenantId, salesDocument.tenantId), eq(sunatFile.documentId, salesDocument.id)),
    )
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
    .where(sql`${salesDocument.id} = any(${sql.param(missing)}::uuid[])`)
    .orderBy(salesDocument.id, desc(sunatFile.id));
  const files: TypedFile[] = [];
  const left: Loaded[] = [];
  for (const { document, file, saleNoteId, links } of rows) {
    const { tenantId, type, series, number, status, movesStock, total } = document;
    const name = `${document.issuerRuc}-${TYPE_CODES[type]}-${series}-${number}`;
    const byHand = document.affectedId !== null && document.issuedBy !== null;
    if (file && SENT.includes(status)) {
      const sale = saleNoteId ? { saleNoteId, links, byHand } : undefined;
      files.push({ ...file, name, tenantId, returnsGoods: movesStock, sale });
      continue;
    }
    // Its sale, or the void of its sale, gets another one by itself.
    if (saleNoteId && !byHand && status !== "conflict") continue;
    const note = status === "pending" ? "SUNAT never got it: issue it again, with a new number" : LEFT[status];
    if (note) left.push({ name, total, result: "NOT LOADED", note });
  }
  return { files, left };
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
  { apply, kept }: { apply: boolean; kept: string[] },
): Promise<Loaded[]> {
  const done: Loaded[] = [];
  const read = new Map<string, { document: TypedDocument; file: TypedFile }>();
  for (const file of files) {
    try {
      const document = readDocument(file.xml, file.hash);
      // The first one: those of the damaged database say more.
      if (!read.has(document.fileName)) read.set(document.fileName, { document, file });
    } catch (error) {
      done.push({ name: file.name, total: "", result: "NOT LOADED", note: (error as Error).message });
    }
  }
  const wrong = kept.find((name) => read.get(name)?.document.type !== "credit_note");
  if (wrong) throw new Error(`--kept ${wrong}: there is no credit note with that name, like 20123456789-07-FC01-3.`);
  // A credit note goes after what it credits.
  const order = ({ document }: { document: TypedDocument }) =>
    (document.type === "credit_note" ? 1e15 : 0) + document.issuedAt.getTime();
  for (const { document, file } of [...read.values()].sort((a, b) => order(a) - order(b))) {
    const report = (outcome: Outcome) => done.push({ name: document.fileName, total: document.total, ...outcome });
    try {
      const outcome = await asSystem(db, await ownerOf(db, document, file), async (hold) => {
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

async function ownerOf(db: Database, { issuerRuc }: TypedDocument, { tenantId }: TypedFile): Promise<string> {
  const own = tenantId ? eq(company.tenantId, tenantId) : eq(company.ruc, issuerRuc);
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
  // Its register sale gets it, and a void one its credit note.
  if (recovered && document.type !== "credit_note") return null;
  if (!recovered && file.sale) {
    const credited = document.credits && (await findCredited(hold, document.credits.document));
    // A note that a person issued does not come with its sale.
    if (!file.sale.byHand || credited?.status !== "accepted") return leaveToSale(hold, document, file.sale);
  }

  const notes: string[] = [];
  const issued =
    document.type === "credit_note"
      ? await issueNote(hold, document, file.returnsGoods ?? cameBack, notes)
      : await issueSale(hold, { ...document, type: document.type }, notes);
  if (issued.total !== toAmount(document.total) || issued.igv !== toAmount(document.igv)) {
    fail(
      409,
      `It would be S/ ${issued.total} with S/ ${issued.igv} of IGV, and it was ${document.total} with ${document.igv}. Correct the IGV of its products.`,
    );
  }
  if (recovered) {
    await tx.update(recoveredDocument).set({ documentId: issued.id }).where(eq(recoveredDocument.id, recovered.id));
  }
  const [account] = await tx
    .select({ id: sunatAccount.id })
    .from(sunatAccount)
    .where(and(eq(sunatAccount.tenantId, tenantId), isNull(sunatAccount.deletedAt)));
  const [saved] = await tx
    .insert(schema.sunatFile)
    .values({
      ...{ tenantId, documentId: issued.id, accountId: account?.id ?? null },
      ...{ fileName: document.fileName, xml: file.xml, hash: document.hash },
    })
    .returning({ id: schema.sunatFile.id });
  await markAsSent(hold, SALES_DOCUMENT, issued.id, saved?.id);
  await hold.audit({
    action: "sales_document.recovered",
    entity: "sales_document",
    entityId: issued.id,
    before: { status: "pending" },
    after: { status: "unknown", document: `${series}-${number}` },
  });
  return { result: "loaded", note: notes.join(". ") };
}

/** TicketYa had not been told of it, so `after-restore documents` did not see it. A second one would be issued. */
async function leaveToSale(
  { tx, tenantId }: Hold,
  { type, series, number, issuedAt, total }: TypedDocument,
  { saleNoteId, links, byHand }: NonNullable<TypedFile["sale"]>,
): Promise<Outcome> {
  const isNote = type === "credit_note";
  const [sale] = await tx
    .select({ documentId: registerSale.documentId, status: registerSale.status })
    .from(registerSale)
    .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.saleNoteId, saleNoteId)));
  await tx.insert(recoveredDocument).values({
    ...{ tenantId, saleNoteId, series, number, issuedAt, links, total: toAmount(total) },
    type: isNote ? (series.startsWith("F") ? "factura_credit_note" : "boleta_credit_note") : type,
  });
  const check = (note: string): Outcome => ({ result: "CHECK", note });
  if (byHand) return check("Its sale comes first: open the ERP, wait for SUNAT and run this again");
  if (!isNote && sale?.status === "voided")
    return check("In the copy its register sale is void, without this document");
  if (!isNote && sale?.documentId) return check("In the copy its register sale has another document");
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

async function issueSale(hold: Hold, document: Sale, notes: string[]) {
  const { type, series, number, issuedAt, currency, customer, instalments } = document;
  const branchId = await branchOfSeries(hold, series);
  if (!branchId) fail(409, `The series ${series} is missing: create it first`);
  const sent = await guideLinesOf(hold, document.guides, notes);
  const lines = [];
  for (const { code, description, unit, quantity, unitPrice, igvType } of document.lines) {
    const line = { description, quantity, unitPrice };
    // Its goods left with the guide.
    const guided = sent.find(
      (one) => one.code === code && one.description === description && one.left.gte(decimal(quantity)),
    );
    const found = guided ? guided.productId : code && (await findProduct(hold, code));
    const known = found ? await igvOf(hold, found) : "taxed";
    if (known !== igvType) {
      const what = `"${description}" (${code ?? "without code"}) was sold as ${igvType}`;
      fail(409, found ? `${what} and here it is ${known}: correct the product` : `${what}: create the product first`);
    }
    if (guided) {
      guided.left = guided.left.minus(decimal(quantity));
      lines.push({ ...line, guide: { id: guided.guideId, position: guided.position } });
      continue;
    }
    if (!found) notes.push(code ? `Product ${code} is missing: free text, no stock` : `"${description}" is free text`);
    lines.push({ ...line, ...(found ? { productId: found } : { unit }) });
  }
  if (instalments.length === 0) {
    notes.push(
      type === "factura" ? "Paid at once, method unknown" : "Taken as paid, method unknown: a boleta does not say",
    );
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
  if (issued.notice) fail(409, `Register the exchange rate of ${issued.document.issueDate} first`);
  const { name } = issued.document.customer ?? {};
  if (customer && name !== customer.name) notes.push(`Here its customer is called "${name}"`);
  return issued.document;
}

/** The lines of the guides that are here. The ones that are not have to be told, because nothing brings them back. */
async function guideLinesOf({ tx, tenantId }: Hold, names: string[], notes: string[]) {
  const all = [];
  for (const name of names) {
    const [series = "", number = ""] = name.split("-");
    const lines = await tx
      .select({ line: despatchGuideLine })
      .from(despatchGuideLine)
      .innerJoin(
        despatchGuide,
        and(eq(despatchGuide.tenantId, despatchGuideLine.tenantId), eq(despatchGuide.id, despatchGuideLine.guideId)),
      )
      .where(
        and(
          eq(despatchGuide.tenantId, tenantId),
          eq(despatchGuide.series, series),
          eq(despatchGuide.number, Number(number)),
        ),
      )
      .orderBy(despatchGuideLine.position);
    if (lines.length === 0) notes.push(`Guide ${name} is not here: its goods leave with this document`);
    all.push(...lines.map(({ line }) => ({ ...line, left: decimal(line.quantity) })));
  }
  return all;
}

async function igvOf({ tx, tenantId }: Hold, id: string) {
  const [row] = await tx
    .select({ igvType: product.igvType })
    .from(product)
    .where(and(eq(product.tenantId, tenantId), eq(product.id, id)));
  return row?.igvType ?? "taxed";
}

async function issueNote(hold: Hold, document: TypedDocument, returnsGoods: boolean, notes: string[]) {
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
  if (reason.goods) notes.push(goods ? "Its goods come back" : "Its goods do not come back");
  const base = { reasonCode: credits.reasonCode, reason: credits.reason, returnsGoods: goods };
  let lines: { position: number; quantity?: string; amount?: string }[] | undefined;
  if (reason.credits !== "all") {
    const sold = await tx
      .select()
      .from(salesDocumentLine)
      .where(and(eq(salesDocumentLine.tenantId, tenantId), eq(salesDocumentLine.documentId, affected.id)))
      .orderBy(salesDocumentLine.position);
    const free = new Set(sold);
    lines = document.lines.map((line) => {
      // One that came back as free text lost its code.
      const same = [...free].filter(
        ({ code, description }) => (code === line.code || code === null) && description === line.description,
      );
      const mine = same.find(({ unitPrice }) => decimal(unitPrice).eq(line.unitPrice)) ?? same[0];
      if (!mine) fail(409, `"${line.description}" is not in ${credits.document}`);
      free.delete(mine);
      const { position } = mine;
      return reason.credits === "amount"
        ? { position, amount: line.total }
        : { position, quantity: decimal(toQuantity(line.quantity)).toFixed() };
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

/** Documents print the SKU, or else the internal code with its zeros. */
async function findProduct({ tx, tenantId }: Hold, code: string): Promise<string | undefined> {
  const byCode = paddedCode(Number(code)) === code ? eq(product.code, Number(code)) : undefined;
  const rows = await tx
    .select({ id: product.id, sku: product.sku, active: product.active, deletedAt: product.deletedAt })
    .from(product)
    .where(and(eq(product.tenantId, tenantId), or(eq(product.sku, code), byCode)))
    .orderBy(product.id);
  // An old product may keep the SKU that its replacement uses now.
  const rank = ({ sku, active, deletedAt }: (typeof rows)[number]) =>
    (deletedAt ? 0 : 4) + (active ? 2 : 0) + (sku === code ? 1 : 0);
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
