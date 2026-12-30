import { INVALID_STATUSES, type SalesDocumentSummary } from "@ticketya/erp-api/schemas/sales-documents";

export type DocumentStatus = SalesDocumentSummary["status"];

/** Where a document is with SUNAT, as in "States of a document" of docs/erp/einvoicing.md. */
export const DOCUMENT_STATUSES: Record<DocumentStatus, string> = {
  pending: "Por enviar a SUNAT",
  sending: "Enviando a SUNAT",
  processing: "En proceso en SUNAT",
  unknown: "Sin respuesta de SUNAT",
  needs_fix: "Por corregir",
  conflict: "En conflicto con SUNAT",
  accepted: "Aceptado",
  rejected: "Rechazado",
  expired: "Fuera de plazo",
  cancelled: "Cancelado",
  superseded: "Reemplazado",
  voided: "Anulado",
};

/** It has no value for SUNAT, so it is not a sale. What is owed stays owed until something replaces or reverses it. */
export const isInvalid = (status: DocumentStatus) => INVALID_STATUSES.some((invalid) => invalid === status);

/** It changes on its own, so a screen that shows it asks again. */
export const isMoving = (status: DocumentStatus) =>
  status === "pending" || status === "sending" || status === "processing" || status === "unknown";

export function statusTone(status: DocumentStatus): "good" | "bad" | "waiting" | "over" {
  if (status === "accepted") return "good";
  if (isMoving(status)) return "waiting";
  // Nobody has to do anything about these: it was decided here.
  return status === "voided" || status === "cancelled" || status === "superseded" ? "over" : "bad";
}

export function paymentStatus({ payment }: Pick<SalesDocumentSummary, "payment">): string {
  // A credit note is not paid.
  if (!payment) return "—";
  if (Number(payment.balance) === 0) {
    // A credit note, or the void of the document, took all of the debt.
    return Number(payment.paid) === 0 && Number(payment.credited) > 0 ? "Sin deuda" : "Pagado";
  }
  return Number(payment.paid) === 0 ? "Por cobrar" : "Pagado en parte";
}

/** `F001-12`. */
export const documentNumber = ({ series, number }: Pick<SalesDocumentSummary, "series" | "number">) =>
  `${series}-${number}`;
