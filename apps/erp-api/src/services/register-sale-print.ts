import type { PrintableDocument, PrintDocumentAnswer, PrintDocumentRequest } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/erp-db";
import { formatAddress } from "@ticketya/shared/ubigeo";
import { and, eq } from "drizzle-orm";
import { amountInWords } from "../lib/amount-in-words";
import { recordAudit } from "../lib/audit";
import { qrText } from "../lib/qr-text";
import type { SalesDocument } from "../schemas/sales-documents";
import { saveDelivery, whyNotDeliverable } from "./document-deliveries";
import { asSystem, type Hold } from "./register-sales";
import { readSalesDocument, toResponse } from "./sales-documents";
import { getSignature } from "./sunat-sending";

const { documentDelivery, registerSale, salesDocument } = schema;

const PENDING: PrintDocumentAnswer = { status: "pending" };
const refused = (reason: string): PrintDocumentAnswer => ({ status: "refused", reason });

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
    const [sale] = await hold.tx
      .select()
      .from(registerSale)
      .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.saleNoteId, saleNoteId)))
      // A void of the sale that is being saved counts. The sale first and then its document, as whoever voids it does.
      .for("share");
    // Its message is on its way.
    if (!sale || sale.status === "awaiting_sale") return PENDING;
    if (sale.status === "waiting")
      return refused("La tienda de esta caja todavía no está unida a una sucursal del ERP.");
    if (sale.status === "void_pending" || sale.status === "voided") {
      return refused("Esta venta está anulada, así que su comprobante no se entrega.");
    }
    if (!sale.requestedDocument) return refused("En esta venta no se pidió boleta ni factura.");
    if (!sale.documentId) {
      if (!sale.documentProblem) return PENDING;
      return refused(`No se pudo emitir. ${sale.documentProblemDetail ?? "Alguien tiene que revisarlo en el ERP."}`);
    }
    return printLocked(hold, sale.documentId, { userId, onlyCheck, preview });
  });

async function printLocked(
  hold: Hold,
  documentId: string,
  { userId, onlyCheck, preview }: { userId: string; onlyCheck: boolean; preview: boolean },
): Promise<PrintDocumentAnswer> {
  const { tx, tenantId, branches } = hold;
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
  if (!given && !preview) {
    // By who gives it, and not by the system.
    const audit: Hold["audit"] = (...entries) => recordAudit(tx, { tenantId, userId }, ...entries);
    await saveDelivery({ tx, tenantId, userId, audit }, documentId, "80mm");
  }
  return { status: "ready", document };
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
