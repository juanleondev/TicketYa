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
import { markAsSent } from "../../src/services/recovered-documents";
import { asSystem, type Hold } from "../../src/services/register-sales";
import { issueSalesDocument } from "../../src/services/sales-documents";
import { SALES_DOCUMENT } from "../../src/services/sendable";
import { readDocument, type TypedDocument } from "./read-document";

const {
  company,
  despatchGuide,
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
  returnsGoods?: boolean;
  /** The register sale of the document, or of the one that a credit note credits. */
  sale?: { saleNoteId: string; links: number } | undefined;
};
export type Loaded = { name: string; total: string; result: "loaded" | "NOT LOADED"; note: string };

export const readFolder = (folder: string): TypedFile[] =>
  readdirSync(folder)
    .filter((name) => /\.xml$/i.test(name))
    .sort()
    .map((name) => ({ name, xml: decodeXml(readFileSync(join(folder, name))) }));

/** What the damaged database sent of each document that SUNAT accepted or may have. */
export async function filesIn(db: Database): Promise<TypedFile[]> {
  const { registerSaleDocument, registerSaleLink: link, sunatFile } = schema;
  const rows = await db
    .selectDistinctOn([sunatFile.documentId], {
      name: sunatFile.fileName,
      xml: sunatFile.xml,
      hash: sunatFile.hash,
      status: salesDocument.status,
      movesStock: salesDocument.movesStock,
      saleNoteId: registerSale.saleNoteId,
      links: sql<number>`(select count(*)::int from ${link} where ${link.tenantId} = ${registerSale.tenantId}
        and ${link.saleNoteId} = ${registerSale.saleNoteId})`,
    })
    .from(sunatFile)
    .innerJoin(
      salesDocument,
      and(eq(salesDocument.tenantId, sunatFile.tenantId), eq(salesDocument.id, sunatFile.documentId)),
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
    .orderBy(sunatFile.documentId, desc(sunatFile.id));
  return rows
    .filter(({ status }) => ["accepted", "sending", "processing", "unknown", "pending"].includes(status))
    .map(({ status: _status, movesStock, saleNoteId, links, ...file }) => ({
      ...file,
      returnsGoods: movesStock,
      sale: saleNoteId ? { saleNoteId, links } : undefined,
    }));
}

/** Undoes what a run without `--apply` did to find out what would happen. */
class DryRun extends Error {
  readonly note: string;
  constructor(note: string) {
    super("Dry run");
    this.note = note;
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
  const read: { document: TypedDocument; file: TypedFile }[] = [];
  for (const file of files) {
    try {
      read.push({ document: readDocument(file.xml, file.hash), file });
    } catch (error) {
      done.push({ name: file.name, total: "", result: "NOT LOADED", note: (error as Error).message });
    }
  }
  // A credit note goes after what it credits.
  const order = ({ document }: (typeof read)[number]) =>
    (document.type === "credit_note" ? 1e15 : 0) + document.issuedAt.getTime();
  const seen = new Set<string>();
  for (const { document, file } of read.sort((a, b) => order(a) - order(b))) {
    const name = `${document.series}-${document.number}`;
    if (seen.has(document.fileName)) continue;
    seen.add(document.fileName);
    const report = (result: Loaded["result"], note: string) => done.push({ name, total: document.total, result, note });
    try {
      const owners = await db
        .select({ tenantId: company.tenantId })
        .from(company)
        .where(and(eq(company.ruc, document.issuerRuc), isNull(company.deletedAt)));
      const [owner] = owners;
      if (!owner || owners.length > 1) {
        report("NOT LOADED", owner ? "Several businesses have its RUC" : "No business has its RUC");
        continue;
      }
      const note = await asSystem(db, owner.tenantId, async (hold) => {
        const said = await load(hold, document, file, !kept.includes(name));
        if (!apply && said !== null) throw new DryRun(said);
        return said;
      });
      if (note !== null) report("loaded", note);
    } catch (error) {
      if (error instanceof DryRun) report("loaded", error.note);
      else report("NOT LOADED", refusalOf(error) ?? describeError(error));
    }
  }
  return done;
}

/** What there is to know about it. Null when there is nothing to do. */
async function load(hold: Hold, document: TypedDocument, file: TypedFile, cameBack: boolean): Promise<string | null> {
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
  if (!recovered && file.sale) return leaveToSale(hold, document, file.sale);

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
  return notes.join(". ");
}

/** TicketYa had not been told of it, so `after-restore documents` did not see it. A second one would be issued. */
async function leaveToSale(
  { tx, tenantId }: Hold,
  { type, series, number, issuedAt, total }: TypedDocument,
  { saleNoteId, links }: NonNullable<TypedFile["sale"]>,
): Promise<string> {
  const isNote = type === "credit_note";
  if (!isNote) {
    const [sale] = await tx
      .select({ documentId: registerSale.documentId, status: registerSale.status })
      .from(registerSale)
      .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.saleNoteId, saleNoteId)));
    if (sale?.documentId)
      fail(409, "In the copy its register sale has another document: look at both in SUNAT's portal");
    if (sale?.status === "voided") fail(409, "In the copy its register sale is void: look at it in SUNAT's portal");
  }
  await tx.insert(recoveredDocument).values({
    ...{ tenantId, saleNoteId, series, number, issuedAt, links, total: toAmount(total) },
    type: isNote ? (series.startsWith("F") ? "factura_credit_note" : "boleta_credit_note") : type,
  });
  return "Of a register sale, which gets it again";
}

type Sale = TypedDocument & { type: "factura" | "boleta" };

async function issueSale(hold: Hold, document: Sale, notes: string[]) {
  const { tx, tenantId } = hold;
  const { type, series, number, issuedAt, currency, customer, instalments, guides } = document;
  const branchId = await branchOfSeries(hold, series);
  if (!branchId) fail(409, `The series ${series} is missing: create it first`);
  const lines = [];
  for (const { code, description, unit, quantity, unitPrice, igvType } of document.lines) {
    const found = code ? await findProduct(hold, code) : undefined;
    if (!found) {
      if (igvType !== "taxed") fail(409, `Create the product ${code ?? ""} "${description}" first: it has no IGV`);
      notes.push(code ? `Product ${code} is missing: free text, no stock` : `"${description}" is free text`);
    }
    lines.push({ description, quantity, unitPrice, ...(found ? { productId: found } : { unit }) });
  }
  // Their goods left with them, if they are here.
  let withGuide = false;
  for (const guide of guides) {
    const [series = "", number = ""] = guide.split("-");
    const own = and(
      eq(despatchGuide.tenantId, tenantId),
      eq(despatchGuide.series, series),
      eq(despatchGuide.number, Number(number)),
    );
    if ((await tx.$count(despatchGuide, own)) === 0) continue;
    withGuide = true;
    notes.push(`Guide ${guide} is here: no stock moved, and do not invoice it again`);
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
    ...{ soldAt: issuedAt, movesStock: !withGuide },
    given: { series, number, issuedAt },
  });
  return issued.document;
}

async function issueNote(hold: Hold, document: TypedDocument, returnsGoods: boolean, notes: string[]) {
  const { tx, tenantId } = hold;
  const { series, number, issuedAt, credits } = document;
  if (!credits) fail(409, "It does not say what it credits");
  const [affectedSeries = "", affectedNumber = ""] = credits.document.split("-");
  const [affected] = await tx
    .select()
    .from(salesDocument)
    .where(
      and(
        eq(salesDocument.tenantId, tenantId),
        eq(salesDocument.series, affectedSeries),
        eq(salesDocument.number, Number(affectedNumber)),
      ),
    );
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
      const same = [...free].filter(({ code, description }) => code === line.code && description === line.description);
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

/** Documents print the SKU, or else the code. */
async function findProduct({ tx, tenantId }: Hold, code: string): Promise<string | undefined> {
  const byCode = /^\d{1,9}$/.test(code) ? eq(product.code, Number(code)) : undefined;
  const rows = await tx
    .select({ id: product.id, sku: product.sku, deletedAt: product.deletedAt })
    .from(product)
    .where(and(eq(product.tenantId, tenantId), or(eq(product.sku, code), byCode)));
  const live = rows.filter(({ deletedAt }) => !deletedAt);
  const best = (live.length > 0 ? live : rows).sort((a, b) => Number(b.sku === code) - Number(a.sku === code));
  return best[0]?.id;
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
