import type { AttentionGuide, SendingState } from "@ticketya/erp-api/schemas/sunat-attention";
import type { DocumentSending } from "@ticketya/erp-api/schemas/sunat-sending";
import { toLimaDateString } from "@ticketya/shared";

type Status = AttentionGuide["status"];
type Guide = Pick<AttentionGuide, "status" | "lastDay" | "movesStock">;

const UNSETTLED: readonly string[] = [
  "pending",
  "sending",
  "processing",
  "unknown",
  "needs_fix",
  "conflict",
  "rejected",
  "expired",
] satisfies Status[];
/** Those whose situation has something to say. */
export const isUnsettledGuide = (status: string): status is Status => UNSETTLED.includes(status);

/** Something else may still happen to it by itself. */
export const isGuideWaiting = (status: Status) =>
  status === "pending" || status === "sending" || status === "processing" || status === "unknown";

/** One that SUNAT never got is over with its last day, before the API settles it. */
const actualStatus = ({ status, lastDay }: Pick<Guide, "status" | "lastDay">, now: Date): Status =>
  status === "pending" && lastDay < toLimaDateString(now) ? "expired" : status;

/** Asking SUNAT again can help, and the API allows it. A guide with wrong data would end the same. */
export const canRetryGuide = (
  guide: Pick<Guide, "status" | "lastDay">,
  sending: SendingState,
  now = new Date(),
): boolean => sending === "on" && isGuideWaiting(actualStatus(guide, now));

/** What happened to a guide that SUNAT has not accepted, and what to do. Its goods cannot leave meanwhile. */
export function describeGuide(
  guide: Guide,
  sending: SendingState,
  { mayRetry, mayClose }: { mayRetry: boolean; mayClose: boolean },
  now = new Date(),
): { title: string; help: string } {
  const status = actualStatus(guide, now);
  // Its goods left the stock when it was issued, and come back when it is closed. An adjustment would bring them twice.
  const stock = guide.movesStock
    ? ` ${mayClose ? "Ciérrala e indica" : "El dueño debe cerrar esta e indicar"} dónde están los productos, para que su stock vuelva.`
    : "";
  if (status === "rejected") {
    return {
      title: "SUNAT la rechazó",
      help: `No es válida y su número ya no se puede usar. Emite otra guía.${stock}`,
    };
  }
  if (status === "expired") {
    return { title: "Pasó su plazo y no se envió", help: `No es válida. Emite otra guía.${stock}` };
  }
  if (status === "needs_fix") {
    return {
      title: "SUNAT no la recibió por un dato errado",
      // While it is open, its transfer or its document does not take another one.
      help: `No es válida y no se puede corregir. ${mayClose ? "Ciérrala" : "Pide al dueño que la cierre"} y emite otra guía con el dato correcto.`,
    };
  }
  if (status === "conflict") {
    return {
      title: "SUNAT tiene otra guía con este número",
      help: `Mira en el portal de SUNAT de quién es ese número antes de emitir otra.${mayClose ? " Después ciérrala." : " El dueño puede cerrarla."}`,
    };
  }
  if (guide.lastDay < toLimaDateString(now)) {
    return {
      title: "Pasó su plazo y SUNAT no confirma que la aceptó",
      help: `No emitas otra todavía: esta aún podría ser aceptada. Búscala en el portal de SUNAT.${mayClose ? " Si no aparece, ciérrala." : ""}`,
    };
  }
  const title = {
    pending: "SUNAT todavía no la recibe",
    sending: "SUNAT todavía no la recibe",
    processing: "SUNAT la recibió y la está revisando",
    unknown: "SUNAT no confirmó si la recibió",
  }[status];
  if (sending === "paused") return { title, help: "Seguirá cuando se reanude el envío de guías." };
  if (sending === "not_ready") return { title, help: "Seguirá cuando la conexión para enviar guías esté lista." };
  return { title, help: `Lo seguimos intentando.${mayRetry ? " También puedes intentarlo ahora." : ""}` };
}

const SENT: Record<string, string> = {
  // SUNAT only says it for a ticket.
  accepted: "SUNAT la aceptó",
  rejected: "SUNAT la rechazó",
  processing: "SUNAT la recibió y la está revisando",
  not_reported: "SUNAT no la recibió",
  account_blocked: "SUNAT no aceptó el usuario SOL o las credenciales de guías",
  already_registered: "SUNAT ya tenía este número",
  not_found: "SUNAT no la encuentra",
  unknown: "No sabemos si SUNAT la recibió",
  late: "No se envió: ya había pasado su plazo",
};
const LOOKED_UP: Record<string, string> = {
  ...SENT,
  processing: "SUNAT todavía la está revisando",
  unknown: "SUNAT no respondió",
};

type Attempt = Pick<DocumentSending["attempts"][number], "kind" | "outcome">;
export function describeGuideAttempt({ kind, outcome }: Attempt): { action: string; result: string } {
  const action = kind === "send" ? "Envío" : "Consulta";
  if (outcome === null) return { action, result: "Sin respuesta todavía" };
  return { action, result: (kind === "send" ? SENT : LOOKED_UP)[outcome] ?? outcome };
}

/** "1 guía" or "3 guías". */
export const countGuides = (total: number) => `${total} ${total === 1 ? "guía" : "guías"}`;
