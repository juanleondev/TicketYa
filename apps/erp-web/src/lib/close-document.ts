import type { AttentionDocument } from "@ticketya/erp-api/schemas/sunat-attention";
import type { CloseDocumentRequest } from "@ticketya/erp-api/schemas/sunat-sending";
import { toLimaDateString } from "@ticketya/shared";
import { isIsoDate } from "./dates";

type As = CloseDocumentRequest["as"];
type Closable = Pick<AttentionDocument, "status" | "reason" | "lastDay" | "type" | "fromRegister" | "registered">;

const isCreditNote = (type: AttentionDocument["type"]) =>
  type === "factura_credit_note" || type === "boleta_credit_note";

const isLate = ({ reason, lastDay }: Closable, now: Date) => reason === "late" || toLimaDateString(now) > lastDay;

/**
 * SUNAT has a document with its number, and a person has to say whose it is. While there is time, the lookups may
 * still settle one that is only `registered`.
 */
export const isConflict = (document: Closable, now = new Date()) =>
  document.status === "conflict" || (document.registered && document.status !== "rejected" && isLate(document, now));

/**
 * How a person can close it: the same rules as `closeDocument` in the API, which has the last word. None while
 * SUNAT may still accept it: closing it then would leave a valid document that here does not count.
 */
export function closingsOf(document: Closable, now = new Date()): As[] {
  const { status, fromRegister } = document;
  // The API cannot undo the sale of a register yet, only confirm its document.
  if (fromRegister) return isConflict(document, now) ? ["accepted"] : [];
  if (status === "rejected") return ["superseded", "cancelled"];
  if (isConflict(document, now)) return ["accepted", "superseded"];
  const late = isLate(document, now);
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
        label: note ? "Corresponde otra nota de crédito" : "La venta sigue, con otro comprobante",
        description: "Lo emites después de cerrar este, si todavía no lo hiciste. Este número no se vuelve a usar.",
      };
    case "cancelled":
      return {
        label: note ? "Ya no corresponde la nota de crédito" : "La venta se canceló",
        description: status === "rejected" ? "No se emitirá otro." : "El cliente nunca recibió este comprobante.",
      };
    case "expired":
      return {
        label: "Pasó su plazo y SUNAT no lo tiene",
        description: note
          ? "Consulta con tu contador qué corresponde emitir."
          : "Si la venta sigue, consulta con tu contador y emite otro comprobante.",
      };
  }
}

/** SUNAT rejected it: there is nothing to look up. */
export const asksPortal = ({ status }: Closable) => status !== "rejected";

/** The goods and the debt of a sale come back, unless SUNAT has it. A credit note never applied its own. */
export const asksGoods = (as: As | "", { type }: Closable) => as !== "" && as !== "accepted" && !isCreditNote(type);

/** Where the goods are. For the API those `with_customer` are also back, until the sale is issued again. */
type Goods = "never_left" | "returned" | "with_customer";

/** The answers that can be true. */
export const goodsOf = (as: As): Goods[] =>
  as === "superseded"
    ? ["never_left", "with_customer"]
    : as === "expired"
      ? ["never_left", "returned", "with_customer"]
      : ["never_left", "returned"];

/** The sale stands without a valid document. */
export const needsAnother = ({ as, goods }: Pick<ClosingTyped, "as" | "goods">, { type }: Closable) =>
  !isCreditNote(type) && (as === "superseded" || (as === "expired" && goods === "with_customer"));

export interface BackTyped {
  day: string;
  time: string;
}

export interface ClosingTyped {
  as: As | "";
  reason: string;
  checkedInSunat: boolean;
  goods: Goods | "";
  /** When they were back: only if it was not now. */
  back: BackTyped | null;
}

export type ClosingErrors = Partial<Record<"as" | "reason" | "checkedInSunat" | "goods" | "back", string>>;

/** Null until both are there. Lima is always UTC-5. */
export const toInstant = ({ day, time }: BackTyped): string | null =>
  isIsoDate(day) && /^\d\d:\d\d$/.test(time) ? new Date(`${day}T${time}:00-05:00`).toISOString() : null;

/** What is missing, or what to send. */
export function checkClosing(typed: ClosingTyped, document: Closable) {
  const { as, checkedInSunat, goods, back } = typed;
  const reason = typed.reason.trim();
  const errors: ClosingErrors = {};
  if (!as) errors.as = "Elige qué pasó.";
  if (reason.length < 10) errors.reason = "Explica el motivo con al menos 10 letras.";
  if (isConflict(document) && !checkedInSunat) errors.checkedInSunat = "Primero búscalo en SUNAT.";
  const needsGoods = asksGoods(as, document);
  if (needsGoods && !goods) errors.goods = "Elige una respuesta.";
  const returnedAt = needsGoods && goods === "returned" && back ? toInstant(back) : undefined;
  if (returnedAt === null) errors.back = "Escribe el día y la hora.";
  if (!as || Object.keys(errors).length > 0) return { errors, request: null };
  const request = {
    as,
    reason,
    checkedInSunat: asksPortal(document) && checkedInSunat,
    ...(needsGoods && goods && { goods: goods === "never_left" ? goods : ("returned" as const) }),
    ...(returnedAt && { returnedAt }),
  };
  return { errors, request };
}
