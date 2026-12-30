import type { RegisterSaleDay, RegisterSaleDifference } from "@ticketya/erp-api/schemas/register-sales";
import { formatMoney } from "./amounts";
import { documentNumber, isInvalid } from "./document-status";
import { DOCUMENT_TYPES } from "./sales-document";

export const DIFFERENCES_PATH = "/sales/registers/differences";

type Difference = Pick<
  RegisterSaleDifference,
  "kind" | "registerTotal" | "erpTotal" | "delivery" | "problem" | "document" | "branchId"
>;

const soles = (amount: string | null | undefined) => (amount ? formatMoney(amount, "PEN") : "—");
const HELP_US = "Avísanos para revisarla.";

/** What is different, and what to do about it. */
export function describeDifference(difference: Difference): { title: string; help: string } {
  const { kind, delivery, problem, document, branchId, registerTotal, erpTotal } = difference;
  switch (kind) {
    case "not_arrived":
      if (delivery === "review")
        return {
          title: "Falta decidir si va al ERP",
          help: "Se vendió antes de activar el ERP. Decídelo en TicketYa, en «Envíos al ERP».",
        };
      return delivery === "confirmed"
        ? { title: "No está en el ERP", help: `Llegó y ya no está. ${HELP_US}` }
        : {
            title: "Todavía no llega al ERP",
            help: "TicketYa la envía de nuevo solo. Puedes ver el motivo en TicketYa, en «Envíos al ERP».",
          };
    case "not_in_registers":
      return { title: "Solo está en el ERP", help: `TicketYa no la tiene. ${HELP_US}` };
    case "voided_in_registers":
      return {
        title: "Anulada en TicketYa, pero no en el ERP",
        help:
          problem ??
          (delivery !== "confirmed"
            ? "Su anulación todavía no llega. TicketYa la envía de nuevo solo."
            : document
              ? `Su comprobante ${documentNumber(document)} sigue vigente.`
              : HELP_US),
      };
    case "voided_in_erp":
      return { title: "Anulada en el ERP, pero no en TicketYa", help: HELP_US };
    case "no_document":
      if (document && isInvalid(document.status))
        return {
          title: "Su comprobante no tiene valor",
          help: `SUNAT no tiene como válida la ${DOCUMENT_TYPES[document.type].toLowerCase()} ${documentNumber(document)}.`,
        };
      return {
        title: "Le falta su comprobante",
        help:
          problem ??
          (branchId ? "El cliente lo pidió y todavía no se emite." : "Su tienda no está enlazada con una sucursal."),
      };
    case "other_total":
      return {
        title: "Su total no es el mismo",
        help: [
          `En TicketYa es ${soles(registerTotal)} y en el ERP ${soles(erpTotal)}`,
          ...(document && document.total !== erpTotal ? [`en su comprobante ${soles(document.total)}`] : []),
        ]
          .join(", y ")
          .concat(`. ${HELP_US}`),
      };
  }
}

/** Sales with some difference: one can have several. */
export const countDifferent = (differences: readonly Pick<RegisterSaleDifference, "saleNoteId">[]) =>
  new Set(differences.map(({ saleNoteId }) => saleNoteId)).size;

export const nameDifferent = (sales: number) => (sales === 1 ? "1 venta no coincide" : `${sales} ventas no coinciden`);

/** What the check says of a day. The totals of one with sales in progress are not the same yet. */
export function describeDay({ differences, inProgress }: Pick<RegisterSaleDay, "differences" | "inProgress">): string {
  if (differences > 0) return nameDifferent(differences);
  if (inProgress > 0) return nameInProgress(inProgress);
  return "Coincide";
}

export const nameInProgress = (sales: number) => (sales === 1 ? "1 venta en proceso" : `${sales} ventas en proceso`);
