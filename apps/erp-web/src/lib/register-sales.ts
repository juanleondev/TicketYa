import type { RegisterSale, RegisterSaleSummary } from "@ticketya/erp-api/schemas/register-sales";
import { branchScope, type Session } from "@ticketya/erp-api/session";
import { isInvalid } from "./document-status";
import { DOCUMENT_TYPES } from "./sales-document";

export const REGISTER_SALES_PATH = "/sales/registers";

type Status = RegisterSaleSummary["status"];

export const REGISTER_SALE_STATUSES: Record<Status, string> = {
  to_invoice: "Sin comprobante",
  invoiced: "Con comprobante",
  waiting: "Sin sucursal",
  void_pending: "Anulación pendiente",
  voided: "Anulada",
  awaiting_sale: "Solo llegó su anulación",
};

type State = Pick<RegisterSaleSummary, "status" | "requestedDocument" | "documentProblem" | "document">;

const isPending = ({ status, requestedDocument }: State) => status === "to_invoice" && requestedDocument !== null;

/** Void at the register, but the credit note of its document could not be issued, or SUNAT rejected it. */
const isStuckVoid = ({ status, documentProblem }: State) => status === "void_pending" && documentProblem !== null;

/** SUNAT rejected it, for example: the sale has a document that is worth nothing. */
const hasInvalidDocument = ({ status, document }: State) =>
  status === "invoiced" && document !== null && isInvalid(document.status);

export function describeStatus(sale: State): string {
  if (hasInvalidDocument(sale)) return "Comprobante sin valor";
  if (isStuckVoid(sale)) return "Anulación por resolver";
  if (!isPending(sale)) return REGISTER_SALE_STATUSES[sale.status];
  return sale.documentProblem ? "No se pudo emitir" : "Por emitir";
}

export function toneOf(sale: State): "good" | "bad" | "waiting" | "over" {
  if (isStuckVoid(sale)) return "bad";
  if (isPending(sale)) return sale.documentProblem ? "bad" : "waiting";
  if (sale.status === "invoiced") return hasInvalidDocument(sale) ? "bad" : "good";
  return sale.status === "voided" || sale.status === "to_invoice" ? "over" : "waiting";
}

/** `NV01-12`: the sale note that the customer has. */
export const saleNumber = ({ series, number }: Pick<RegisterSaleSummary, "series" | "number">) => `${series}-${number}`;

/** What the API takes of what was typed in the search, or null when no sale note looks like that. */
export function toNumberFilter(text: string): string | null {
  const number = text
    .trim()
    .toUpperCase()
    .replace(/\s*-\s*/, "-");
  return /^[A-Z0-9]{2,8}(-\d{1,9})?$/.test(number) ? number : null;
}

/** `Boleta`, as in "the customer asked for a boleta". */
export const requestedName = ({ requestedDocument }: Pick<RegisterSaleSummary, "requestedDocument">) =>
  requestedDocument ? DOCUMENT_TYPES[requestedDocument] : "No pidió";

export const LINE_PROBLEMS: Record<NonNullable<RegisterSale["items"][number]["problem"]>, string> = {
  free_text: "Escrito a mano: enlázalo en TicketYa",
  other_catalog: "Es de otro catálogo: no descuenta stock",
  unknown_product: "Su producto no está en el ERP",
};

/** Whether the user may retry it or issue its document. As in the API. */
export function canSolve({ branchId }: Pick<RegisterSaleSummary, "branchId">, session: Session): boolean {
  if (!session.roles.some((role) => role === "owner" || role === "sales")) return false;
  const { write } = branchScope(session);
  return write === "all" || (branchId !== null && write.includes(branchId));
}
