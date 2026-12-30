import type { CloseGuideRequest } from "@ticketya/erp-api/schemas/despatch-guides";
import { toLimaDateString } from "@ticketya/shared";
import { type BackTyped, type ClosingErrors, toInstant } from "./close-document";
import type { DocumentStatus } from "./document-status";

/** `expired` is not offered: it would leave the guide in the list of those to review, as if nobody had answered. */
type As = Exclude<CloseGuideRequest["as"], "expired">;
export interface ClosableGuide {
  status: DocumentStatus;
  lastDay: string;
  /** It took its goods out of the stock. */
  movesStock: boolean;
}

/**
 * How the owner can close it: the same rules as `closeGuide` in the API, which has the last word. None while SUNAT may
 * still accept it.
 */
export function closingsOfGuide({ status, lastDay }: ClosableGuide, now = new Date()): As[] {
  switch (status) {
    case "accepted":
      return ["voided"];
    case "conflict":
      return ["accepted", "superseded"];
    // SUNAT does not have a `pending` one.
    case "pending":
    case "needs_fix":
    case "rejected":
    case "expired":
      return ["superseded", "cancelled"];
    case "sending":
    case "processing":
    case "unknown":
      return toLimaDateString(now) > lastDay ? ["superseded", "cancelled"] : [];
    default:
      return [];
  }
}

export const GUIDE_CLOSINGS: Record<As, { label: string; description: string }> = {
  voided: { label: "Se anuló en SUNAT", description: "Los productos ya no viajan con esta guía." },
  accepted: {
    label: "Es esta misma guía",
    description: "Lo que SUNAT tiene con este número es lo que emitiste. Quedará como aceptada.",
  },
  superseded: {
    label: "Los productos viajan con otra guía",
    description: "La emites después de cerrar esta, si todavía no lo hiciste. Este número no se vuelve a usar.",
  },
  cancelled: { label: "Los productos ya no viajan", description: "No se emitirá otra." },
};

/** A factura or boleta that stands invoices it: the API refuses its void, so nobody should void it in SUNAT first. */
export const isInvoiced = (lines: { quantity: string; toInvoice: string | null }[]) =>
  lines.some(({ quantity, toInvoice }) => toInvoice !== null && Number(toInvoice) < Number(quantity));

/** `must`: it is for sure needed. `may`: only the API knows if SUNAT could have received it. */
export function portalOf({ status }: ClosableGuide): "must" | "may" | null {
  if (status === "rejected" || status === "expired") return null;
  return status === "pending" || status === "needs_fix" ? "may" : "must";
}

/** Where the goods are. For the API those still `outside` are back when the other guide takes them out. */
type Goods = "never_left" | "returned" | "outside";

export const goodsOfGuide = (as: As): Goods[] =>
  as === "superseded" || as === "voided" ? ["never_left", "returned", "outside"] : ["never_left", "returned"];

export const asksGuideGoods = (as: As | "", { movesStock }: ClosableGuide) =>
  movesStock && as !== "" && as !== "accepted";

export interface GuideClosingTyped {
  as: As | "";
  reason: string;
  checkedInSunat: boolean;
  goods: Goods | "";
  /** When they were back, or when the other guide was issued: only if it was not now. */
  back: BackTyped | null;
}

/** What is missing, or what to send. */
export function checkGuideClosing(typed: GuideClosingTyped, guide: ClosableGuide) {
  const { as, checkedInSunat, goods, back } = typed;
  const reason = typed.reason.trim();
  const portal = portalOf(guide);
  const errors: ClosingErrors = {};
  if (!as) errors.as = "Elige qué pasó.";
  if (reason.length < 10) errors.reason = "Explica el motivo con al menos 10 letras.";
  if (portal === "must" && !checkedInSunat) {
    errors.checkedInSunat = guide.status === "accepted" ? "Primero anúlala en SUNAT." : "Primero búscala en SUNAT.";
  }
  const needsGoods = asksGuideGoods(as, guide);
  if (needsGoods && !goods) errors.goods = "Elige una respuesta.";
  const returnedAt = needsGoods && (goods === "returned" || goods === "outside") && back ? toInstant(back) : undefined;
  if (returnedAt === null) errors.back = "Escribe el día y la hora.";
  if (!as || Object.keys(errors).length > 0) return { errors, request: null };
  const request = {
    as,
    reason,
    checkedInSunat: portal !== null && checkedInSunat,
    ...(needsGoods && goods && { goods: goods === "never_left" ? goods : ("returned" as const) }),
    ...(returnedAt && { returnedAt }),
  };
  return { errors, request };
}
