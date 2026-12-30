import type {
  AttentionDocument,
  AttentionReason,
  AttentionVoid,
  SunatAttentionResponse,
} from "@ticketya/erp-api/schemas/sunat-attention";
import type { DocumentSending } from "@ticketya/erp-api/schemas/sunat-sending";
import { toLimaDateString } from "@ticketya/shared";
import { formatDate } from "./dates";

export const TYPES = {
  factura: "Factura",
  boleta: "Boleta",
  factura_credit_note: "Nota de crédito",
  boleta_credit_note: "Nota de crédito",
};
const OTHER_DOCUMENT = "SUNAT tiene otro comprobante con este número";
export type Sending = SunatAttentionResponse["sending"];

const COUNTS: Record<AttentionReason, [one: string, many: string]> = {
  due_soon: ["está por vencer", "están por vencer"],
  late: ["pasó su plazo", "pasaron su plazo"],
  stopped: ["necesita que lo revises", "necesitan que los revises"],
  delayed: ["está demorado", "están demorados"],
};

/** "2 están por vencer y 1 necesita que lo revises", most urgent first. */
export function describeCounts(counts: Record<AttentionReason, number>): string {
  const parts = (Object.keys(COUNTS) as AttentionReason[])
    .filter((reason) => counts[reason] > 0)
    .map((reason) => `${counts[reason]} ${COUNTS[reason][counts[reason] === 1 ? 0 : 1]}`);
  return new Intl.ListFormat("es", { type: "conjunction" }).format(parts);
}

type Deadline = { status: AttentionDocument["status"] | AttentionVoid["status"]; lastDay: string };

/** What is left to send it. Null when sending it is no longer possible. */
export function describeDeadline({ status, lastDay }: Deadline, now = new Date()): string | null {
  if (status === "rejected") return null;
  const days = (Date.parse(lastDay) - Date.parse(toLimaDateString(now))) / 86_400_000;
  if (days < 0) return `Venció el ${formatDate(lastDay)}`;
  return days === 0 ? "Vence hoy" : days === 1 ? "Vence mañana" : `Vence el ${formatDate(lastDay)}`;
}

/**
 * Who can close it by hand: whoever reads this, the owner from the panel, or nobody because it is of a register.
 * `unknown`: where nothing says if it is of a register.
 */
export type Closing = "here" | "owner" | "not_yet" | "unknown";

const CLOSE: Record<Closing, string> = {
  here: "Ciérralo",
  owner: "El dueño puede cerrarlo en «Comprobantes por revisar»",
  unknown: "El dueño puede cerrarlo en «Comprobantes por revisar», salvo que sea de una venta de caja",
  not_yet: "Es de una venta de caja y todavía no se puede cerrar: avísanos",
};

/** What happened to it, and what to do. */
export function describeSituation(
  { status, reason }: Pick<AttentionDocument, "status" | "reason">,
  sending: Sending,
  mayRetry: boolean,
  closing: Closing,
): { title: string; help: string } {
  if (status === "rejected") {
    return { title: "SUNAT lo rechazó", help: `No es válido y su número ya no se puede usar. ${CLOSE[closing]}.` };
  }
  if (status === "conflict") {
    return {
      title: OTHER_DOCUMENT,
      help: `No emitas otro todavía. Busca de quién es en el portal de SUNAT. ${closing === "not_yet" ? "Es de una venta de caja: el dueño solo puede confirmar que es este mismo. Si es de otro, avísanos" : `${CLOSE[closing]}${closing === "here" ? " con lo que encuentres" : ""}`}.`,
    };
  }
  // Nothing in it can be changed, so sending it again would end the same.
  if (status === "needs_fix") {
    return {
      title: "SUNAT no lo recibió por un dato errado",
      help: `No emitas otro sin cerrar este. ${CLOSE[closing]}.`,
    };
  }
  if (reason === "late") {
    return {
      title: "Pasó el plazo y SUNAT no confirma que lo aceptó",
      help: `No emitas otro todavía: este aún podría ser aceptado. Búscalo en el portal de SUNAT. ${CLOSE[closing]}${closing === "here" ? " si no aparece" : ""}.`,
    };
  }
  const title = status === "unknown" ? "SUNAT no confirmó si lo recibió" : "SUNAT todavía no lo acepta";
  if (sending === "paused") return { title, help: "Se enviará cuando se reanude el envío." };
  if (sending === "not_ready") return { title, help: "Se enviará cuando la conexión con SUNAT esté lista." };
  return { title, help: `Lo seguimos intentando.${mayRetry ? " También puedes enviarlo ahora." : ""}` };
}

/** What happened to a void, and what to do. Until SUNAT voids it, its document is valid. */
export function describeVoid(
  { status, lastDay }: Pick<AttentionVoid, "status" | "lastDay">,
  sending: Sending,
  isOwner: boolean,
  now = new Date(),
): { title: string; help: string } {
  const credit = isOwner ? "emite una nota de crédito" : "pide al dueño que emita una nota de crédito";
  if (status === "refused") {
    return { title: "SUNAT no aceptó anularlo", help: `Sigue siendo válido. Si no corresponde, ${credit}.` };
  }
  if (status === "late") {
    return { title: "No se anuló a tiempo", help: `Sigue siendo válido. Si no corresponde, ${credit}.` };
  }
  if (status === "needs_fix") {
    const over = lastDay < toLimaDateString(now);
    return {
      title: "SUNAT no recibió la anulación por un dato errado",
      help: over
        ? "Sigue siendo válido y ya pasó el plazo para anularlo. Avísanos para cerrar la anulación."
        : "Sigue siendo válido. Avísanos para corregirlo.",
    };
  }
  const title = "SUNAT todavía no confirma la anulación";
  if (sending === "paused") return { title, help: "Seguirá cuando se reanude el envío." };
  if (sending === "not_ready") return { title, help: "Seguirá cuando la conexión con SUNAT esté lista." };
  // It may have voided it already.
  if (status === "unknown") {
    return { title, help: "Lo seguimos consultando. Mira en el portal de SUNAT si el comprobante ya figura anulado." };
  }
  return { title, help: "Lo seguimos intentando. Mientras no lo confirme, el comprobante sigue siendo válido." };
}

/** "1 anulación" or "3 anulaciones". */
export const countVoids = (total: number) => `${total} ${total === 1 ? "anulación" : "anulaciones"}`;

/** Sending it again can help, and the API allows it. */
export const canRetry = ({ status, reason }: Pick<AttentionDocument, "status" | "reason">, sending: Sending) =>
  sending === "on" && reason !== "late" && !["rejected", "conflict", "needs_fix"].includes(status);

type Attempt = Pick<DocumentSending["attempts"][number], "kind" | "outcome">;

const SENT: Record<string, string> = {
  accepted: "SUNAT lo aceptó",
  rejected: "SUNAT lo rechazó",
  processing: "SUNAT lo recibió y lo está revisando",
  not_reported: "SUNAT no lo recibió",
  account_blocked: "SUNAT no aceptó el usuario SOL o el certificado",
  already_registered: "SUNAT ya tenía este número",
  unknown: "No sabemos si SUNAT lo recibió",
};
const LOOKED_UP: Record<string, string> = {
  ...SENT,
  accepted: "SUNAT lo tiene aceptado",
  rejected: "SUNAT lo tiene rechazado",
  voided: "SUNAT lo tiene anulado",
  not_found: "SUNAT no lo tiene",
  processing: "SUNAT todavía lo está revisando",
};

/** What was done and what came back. `status`: that of the document. */
export function describeAttempt({ kind, outcome }: Attempt, status: string): { action: string; result: string } {
  const action = kind === "send" ? "Envío" : "Consulta";
  if (outcome === null) return { action, result: "Sin respuesta todavía" };
  // What SUNAT said is about whoever has the number. One replaced by hand may also have been rejected as ours.
  const others = { conflict: ["accepted", "rejected", "voided"], superseded: ["accepted", "voided"] }[status];
  if (kind === "lookup" && others?.includes(outcome)) {
    return { action, result: OTHER_DOCUMENT };
  }
  return { action, result: (kind === "send" ? SENT : LOOKED_UP)[outcome] ?? outcome };
}

/** Codes with letters are ours: SUNAT did not say that. */
export const describeIssues = (issues: AttentionDocument["issues"]) =>
  issues
    .map(({ code, message }) => (/^\d+$/.test(code) ? `Respuesta de SUNAT: ${message} (código ${code})` : message))
    .join(". ");
