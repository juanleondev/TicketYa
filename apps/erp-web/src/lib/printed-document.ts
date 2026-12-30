import { TYPE_CODES } from "@ticketya/erp-api/qr-text";
import type { PrintableDocument } from "@ticketya/erp-api/schemas/document-links";
import { toLimaDateString } from "@ticketya/shared";
import { type DocumentStatus, documentNumber, isMoving } from "./document-status";

export { qrText } from "@ticketya/erp-api/qr-text";

type Type = PrintableDocument["type"];

/** What the paper has to call it. */
export const PRINTED_TYPES: Record<Type, string> = {
  factura: "Factura electrónica",
  boleta: "Boleta de venta electrónica",
  factura_credit_note: "Nota de crédito electrónica",
  boleta_credit_note: "Nota de crédito electrónica",
};

/** The name of its files for SUNAT, without extension. Browsers offer it when the paper is saved as a PDF. */
export const fileName = (document: PrintableDocument) =>
  `${document.issuer.ruc}-${TYPE_CODES[document.type]}-${documentNumber(document)}`;

/**
 * Nobody should be given one that is not valid, or that SUNAT may never take. `lastDay`: the last one on which SUNAT takes
 * it, when it is known.
 */
export const isPrintable = (status: DocumentStatus, lastDay?: string, today = toLimaDateString(new Date())) =>
  status === "accepted" || (isMoving(status) && (!lastDay || lastDay >= today));
