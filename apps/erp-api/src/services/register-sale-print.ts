import type {
  PrintableDocument,
  PrintDocumentAnswer,
  PrintDocumentRequest,
  ShareDocumentAnswer,
} from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/erp-db";
import { formatAddress } from "@ticketya/shared/ubigeo";
import { and, eq } from "drizzle-orm";
import { amountInWords } from "../lib/amount-in-words";
import { recordAudit } from "../lib/audit";
import { qrText } from "../lib/qr-text";
import { isOurToken, newToken } from "../lib/secrets";
import type { Write } from "../lib/write";
import type { SalesDocument } from "../schemas/sales-documents";
import type { Bindings } from "../types";
import { saveDelivery, whyNotDeliverable } from "./document-deliveries";
import { createLink, findLink, LINK_TOKEN } from "./document-links";
import { asSystem, type Hold } from "./register-sales";
import { readSalesDocument, toResponse } from "./sales-documents";
import { getSignature } from "./sunat-sending";

const { documentDelivery, registerSale, salesDocument } = schema;

type NotGiven = Extract<ShareDocumentAnswer, { status: "pending" | "refused" }>;
const PENDING: NotGiven = { status: "pending" };
const refused = (reason: string): NotGiven => ({ status: "refused", reason });

/**
 * What a register prints for the customer. The first time it also saves that the customer got it, before the paper
 * comes out: from then on the document cannot be voided. Asking again gives the same paper and saves nothing more.
 * A preview has the same rules, and never saves anything.
 */
export const printRegisterDocument = (
  db: Database,
  { tenantId, saleNoteId, userId, onlyCheck = false }: PrintDocumentRequest,
  { preview = false } = {},
): Promise<PrintDocumentAnswer> =>
  asSystem(db, tenantId, async (hold) => {
    const found = await lockDeliverable(hold, saleNoteId);
    if (found.status !== "ready") return found;
    const { documentId, hash } = found;
    const { tx, branches } = hold;
    const document = toPrintable(toResponse(await readSalesDocument(tx, tenantId, branches, documentId)), hash);
    if (onlyCheck) {
      const { type, series, number } = document;
      return { status: "available", type, series, number };
    }
    const [given] = await tx
      .select({ id: documentDelivery.id })
      .from(documentDelivery)
      .where(and(eq(documentDelivery.tenantId, tenantId), eq(documentDelivery.documentId, documentId)))
      .limit(1);
    // The roll of a register, also when it is one of 58 mm.
    if (!given && !preview) await saveDelivery(writeAs(hold, userId), documentId, "80mm");
    return { status: "ready", document };
  });

/** The link for the customer, made the first time. It counts as given, with the same rules as printing. */
export const shareRegisterDocument = (
  db: Database,
  env: Pick<Bindings, "ERP_APP_URL" | "ERP_SECRETS_KEY">,
  { tenantId, saleNoteId, userId }: PrintDocumentRequest,
): Promise<ShareDocumentAnswer> =>
  asSystem(db, tenantId, async (hold) => {
    const found = await lockDeliverable(hold, saleNoteId);
    if (found.status !== "ready") return found;
    const isOurs = (token: string) => isOurToken(env, LINK_TOKEN, token);
    const old = await findLink(hold.tx, tenantId, hold.branches, found.documentId);
    const link =
      old && (await isOurs(old.token))
        ? old
        : await createLink(writeAs(hold, userId), found.documentId, await newToken(env, LINK_TOKEN), isOurs);
    return { status: "ready", url: `${env.ERP_APP_URL}/d/${link.token}` };
  });

/** By who gives it, and not by the system. */
const writeAs = (hold: Hold, userId: string): Write => ({
  ...hold,
  userId,
  audit: (...entries) => recordAudit(hold.tx, { tenantId: hold.tenantId, userId }, ...entries),
});

/** The document of a sale and its signature, locked, when it can be given to the customer. */
async function lockDeliverable(
  hold: Hold,
  saleNoteId: string,
): Promise<NotGiven | { status: "ready"; documentId: string; hash: string }> {
  const { tx, tenantId, branches } = hold;
  const [sale] = await tx
    .select()
    .from(registerSale)
    .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.saleNoteId, saleNoteId)))
    // A void of the sale that is being saved counts. The sale first and then its document, as whoever voids it does.
    .for("share");
  // Its message is on its way.
  if (!sale || sale.status === "awaiting_sale") return PENDING;
  if (sale.status === "waiting") return refused("La tienda de esta caja todavía no está unida a una sucursal del ERP.");
  if (sale.status === "void_pending" || sale.status === "voided") {
    return refused("Esta venta está anulada, así que su comprobante no se entrega.");
  }
  if (!sale.requestedDocument) return refused("En esta venta no se pidió boleta ni factura.");
  if (!sale.documentId) {
    if (!sale.documentProblem) return PENDING;
    return refused(`No se pudo emitir. ${sale.documentProblemDetail ?? "Alguien tiene que revisarlo en el ERP."}`);
  }
  const { documentId } = sale;
  // Whoever voids it locks it too, and then looks for its deliveries.
  const [locked] = await tx
    .select()
    .from(salesDocument)
    .where(
      and(
        eq(salesDocument.tenantId, tenantId),
        eq(salesDocument.id, documentId),
        branches.where(salesDocument.branchId),
      ),
    )
    .for("no key update");
  if (!locked) throw new Error("The document of a register sale is missing");
  const problem = await whyNotDeliverable(hold, locked);
  if (problem === "invalid")
    return refused("Este comprobante no se puede entregar. Alguien tiene que revisarlo en el ERP.");
  if (problem === "void") return refused("Este comprobante tiene una anulación en curso, así que no se entrega.");
  const hash = await getSignature(tx, tenantId, branches, documentId);
  if (!hash) return PENDING;
  return { status: "ready", documentId, hash };
}

function toPrintable(document: SalesDocument, hash: string): PrintableDocument {
  const { type, issuer, customer, taxed, exempt, unaffected, igvPercentage, igv, total } = document;
  if (type !== "boleta" && type !== "factura") throw new Error("A credit note is not the document of a sale");
  return {
    id: document.id,
    type,
    series: document.series,
    number: document.number,
    issuedAt: document.issuedAt,
    issuer: { ruc: issuer.ruc, name: issuer.name, address: formatAddress(issuer) },
    customer: customer && {
      docType: customer.docType,
      docNumber: customer.docNumber,
      name: customer.name,
      address: customer.address,
    },
    lines: document.lines.map(({ description, quantity, unitName, unitPrice, total }) => ({
      ...{ description, quantity, unitName, unitPrice, total },
    })),
    ...{ taxed, exempt, unaffected, igvPercentage, igv, total },
    words: amountInWords(total, document.currency),
    hash,
    qrText: qrText(document, hash),
  };
}
