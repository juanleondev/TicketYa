import type { AttentionDocument, AttentionReason } from "@ticketya/erp-api/schemas/sunat-attention";
import { toLimaDateString } from "@ticketya/shared";
import { formatDate } from "./dates";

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

type Deadline = Pick<AttentionDocument, "status" | "lastDay">;

/** What is left to send it. Null when sending it is no longer possible. */
export function describeDeadline({ status, lastDay }: Deadline, now = new Date()): string | null {
  if (status === "rejected") return null;
  const days = (Date.parse(lastDay) - Date.parse(toLimaDateString(now))) / 86_400_000;
  if (days < 0) return `Venció el ${formatDate(lastDay)}`;
  return days === 0 ? "Vence hoy" : days === 1 ? "Vence mañana" : `Vence el ${formatDate(lastDay)}`;
}

/** What happened to it, and what to do. */
export function describeSituation(
  { status, reason }: Pick<AttentionDocument, "status" | "reason">,
  paused: boolean,
): { title: string; help: string } {
  if (status === "rejected") {
    return { title: "SUNAT lo rechazó", help: "No es válido y su número ya no se puede usar. Emite otro comprobante." };
  }
  if (status === "conflict") {
    return {
      title: "SUNAT tiene otro comprobante con este número",
      help: "No emitas otro todavía. Pide a tu contador que lo revise en SUNAT.",
    };
  }
  if (reason === "late") {
    return { title: "Pasó el plazo y SUNAT no lo aceptó", help: "Consulta con tu contador antes de emitir otro." };
  }
  if (status === "needs_fix") {
    return {
      title: "SUNAT no lo recibió por un dato errado",
      help: "Corrige el dato y envíalo otra vez. Conserva su número.",
    };
  }
  const title = status === "unknown" ? "SUNAT no confirmó si lo recibió" : "SUNAT todavía no lo acepta";
  return {
    title,
    help: paused ? "Se enviará cuando se reanude el envío." : "Lo seguimos intentando. También puedes enviarlo ahora.",
  };
}

/** Sending it again can help, and the API allows it. */
export const canRetry = ({ status, reason }: Pick<AttentionDocument, "status" | "reason">, paused: boolean) =>
  !paused && reason !== "late" && !["rejected", "conflict", "expired"].includes(status);
