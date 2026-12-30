import type { RequestedDocument, SaleDocument } from "@ticketya/shared";

export const DOCUMENT_NAMES: Record<RequestedDocument, string> = { boleta: "Boleta", factura: "Factura" };

/** `B001-00000012`. Null until the ERP gives it a number. */
export const documentNumber = ({ series, number }: Pick<SaleDocument, "series" | "number">) =>
  series && number !== null ? `${series}-${String(number).padStart(8, "0")}` : null;

/** What someone should know of a document, besides its number and state. */
export function documentNotice(document: SaleDocument): string | null {
  const { type, series, number, state, reason, void: voiding, voidReason } = document;
  // First: whoever reads the reason alone could fix a document whose sale is void, and send it.
  if (voiding === "pending") {
    const name = `La ${type} ${documentNumber({ series, number }) ?? ""}`.trim();
    const missing =
      state === "accepted"
        ? `${name} sigue vigente en SUNAT hasta que termine su anulación en el ERP.`
        : `La nota está anulada. Falta terminar de anular su ${type} en el ERP.`;
    // The ERP waits for someone: without this it would look like it goes on by itself.
    return voidReason ? `${missing} ${voidReason}` : missing;
  }
  if (reason) return reason;
  if (state === "pending") {
    return number === null ? "El ERP todavía no le da número." : "Emitida. SUNAT todavía no responde.";
  }
  return null;
}
