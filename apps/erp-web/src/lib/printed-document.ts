import type { PrintableDocument } from "@ticketya/erp-api/schemas/document-links";
import { toLimaDateString } from "@ticketya/shared";
import { type DocumentStatus, documentNumber, isMoving } from "./document-status";

type Type = PrintableDocument["type"];

/** SUNAT's codes: catalog 01, and catalog 06 for who buys. The XML has the same ones. */
const TYPE_CODES: Record<Type, string> = {
  factura: "01",
  boleta: "03",
  factura_credit_note: "07",
  boleta_credit_note: "07",
};
const ID_CODES = { ruc: "6", dni: "1", ce: "4", passport: "7" } as const;

/** What the paper has to call it. */
export const PRINTED_TYPES: Record<Type, string> = {
  factura: "Factura electrónica",
  boleta: "Boleta de venta electrónica",
  factura_credit_note: "Nota de crédito electrónica",
  boleta_credit_note: "Nota de crédito electrónica",
};

/**
 * What SUNAT wants in the QR, in its order: 6.4 of annex VI of its resolution 114-2019. `hash` is the digest of the
 * signature.
 */
export const qrText = (document: PrintableDocument, hash: string) =>
  [
    document.issuer.ruc,
    TYPE_CODES[document.type],
    document.series,
    document.number,
    document.igv,
    document.total,
    document.issueDate,
    // Without a customer, as in the XML.
    document.customer ? ID_CODES[document.customer.docType] : "0",
    document.customer?.docNumber ?? "-",
    hash,
  ].join("|");

/** The name of its files for SUNAT, without extension. Browsers offer it when the paper is saved as a PDF. */
export const fileName = (document: PrintableDocument) =>
  `${document.issuer.ruc}-${TYPE_CODES[document.type]}-${documentNumber(document)}`;

/**
 * Nobody should be given one that is not valid, or that SUNAT may never take. `lastDay`: the last one on which SUNAT takes
 * it, when it is known.
 */
export const isPrintable = (status: DocumentStatus, lastDay?: string, today = toLimaDateString(new Date())) =>
  status === "accepted" || (isMoving(status) && (!lastDay || lastDay >= today));
