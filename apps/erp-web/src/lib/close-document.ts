import type { AttentionDocument } from "@ticketya/erp-api/schemas/sunat-attention";
import type { CloseDocumentRequest } from "@ticketya/erp-api/schemas/sunat-sending";
import { toLimaDateString } from "@ticketya/shared";
import { isIsoDate } from "./dates";

type As = CloseDocumentRequest["as"];
type Closable = Pick<AttentionDocument, "status" | "reason" | "lastDay" | "type" | "fromRegister">;

export const isCreditNote = (type: AttentionDocument["type"]) =>
  type === "factura_credit_note" || type === "boleta_credit_note";

/**
 * How a person can close it: the same rules as `closeDocument` in the API, which has the last word. None while
 * SUNAT may still accept it: closing it then would leave a valid document that here does not count.
 */
export function closingsOf({ status, reason, lastDay, fromRegister }: Closable, now = new Date()): As[] {
  // The API cannot undo the sale of a register yet, only confirm its document.
  if (fromRegister) return status === "conflict" ? ["accepted"] : [];
  if (status === "rejected") return ["superseded", "cancelled"];
  if (status === "conflict") return ["accepted", "superseded"];
  const late = reason === "late" || toLimaDateString(now) > lastDay;
  if (status === "needs_fix") return ["superseded", "cancelled", ...(late ? ["expired" as const] : [])];
  return late ? ["expired", "cancelled"] : [];
}

export function describeClosing(as: As, { status, type }: Closable): { label: string; description: string } {
  const note = isCreditNote(type);
  switch (as) {
    case "accepted":
      return {
        label: "Es este mismo comprobante",
        description: "Lo que SUNAT tiene con este número es lo que emitiste. Quedará como aceptado.",
      };
    case "superseded":
      return {
        label: note ? "Emitiré otra nota de crédito" : "La venta sigue: emitiré otro comprobante",
        description: "Este número no se vuelve a usar. El nuevo saldrá con otro.",
      };
    case "cancelled":
      return {
        label: note ? "Ya no corresponde la nota de crédito" : "La venta se canceló",
        description: status === "rejected" ? "No se emitirá otro." : "El cliente nunca recibió este comprobante.",
      };
    case "expired":
      return {
        label: "Pasó su plazo y SUNAT no lo tiene",
        description: "Consulta con tu contador qué corresponde emitir.",
      };
  }
}

/** SUNAT rejected it: there is nothing to look up. */
export const asksPortal = ({ status }: Closable) => status !== "rejected";

/** The goods and the debt of a sale come back, unless SUNAT has it. A credit note never applied its own. */
export const asksGoods = (as: As | "", { type }: Closable) => as !== "" && as !== "accepted" && !isCreditNote(type);

export interface ClosingTyped {
  as: As | "";
  reason: string;
  checkedInSunat: boolean;
  goods: "never_left" | "returned" | "";
  /** When they were back: only if it was not now. */
  back: { day: string; time: string } | null;
}

export type ClosingErrors = Partial<Record<"as" | "reason" | "checkedInSunat" | "goods" | "back", string>>;

/** What is missing, or what to send. */
export function checkClosing(typed: ClosingTyped, document: Closable) {
  const { as, checkedInSunat, goods, back } = typed;
  const reason = typed.reason.trim();
  const errors: ClosingErrors = {};
  if (!as) errors.as = "Elige qué pasó.";
  if (reason.length < 10) errors.reason = "Explica el motivo con al menos 10 letras.";
  if (document.status === "conflict" && !checkedInSunat) errors.checkedInSunat = "Primero búscalo en SUNAT.";
  const needsGoods = asksGoods(as, document);
  if (needsGoods && !goods) errors.goods = "Elige una respuesta.";
  // Lima is always UTC-5.
  const returnedAt = needsGoods && asksWhen(typed) && back ? `${back.day}T${back.time}:00-05:00` : null;
  if (returnedAt && !(back && isIsoDate(back.day) && /^\d\d:\d\d$/.test(back.time))) {
    errors.back = "Escribe el día y la hora.";
  }
  if (!as || Object.keys(errors).length > 0) return { errors, request: null };
  const request = {
    as,
    reason,
    checkedInSunat: asksPortal(document) && checkedInSunat,
    ...(needsGoods && goods && { goods }),
    ...(returnedAt && { returnedAt: new Date(returnedAt).toISOString() }),
  };
  return { errors, request };
}

/** If the sale stands they are with the customer: they count as back only until it is issued again. */
export const asksWhen = ({ as, goods }: Pick<ClosingTyped, "as" | "goods">) =>
  goods === "returned" && as !== "superseded";
