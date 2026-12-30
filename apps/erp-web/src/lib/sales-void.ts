import type { SalesDocument, SalesVoid } from "@ticketya/erp-api/schemas/sales-documents";
import { branchScope, type Session } from "@ticketya/erp-api/session";
import { canVoidOn, VOID_DAYS } from "@ticketya/erp-api/voiding";
import { formatMoney } from "./amounts";
import { formatDate } from "./dates";
import { isInvalid } from "./document-status";
import type { Sending } from "./sunat-attention";

type VoidStatus = SalesVoid["status"];

/** SUNAT has not answered it. */
export const isVoidMoving = (status: VoidStatus) =>
  status === "pending" || status === "sending" || status === "processing" || status === "unknown";

/** It may still be voided: until then nothing else is done with the document. */
export const hasOpenVoid = ({ void: asked }: Pick<SalesDocument, "void">) =>
  asked !== null && asked.status !== "refused" && asked.status !== "late";

/** Whether the user could void it, if it is not too late. As in the API. */
export function mayVoid(session: Session, document: SalesDocument): boolean {
  const { write } = branchScope(session);
  return (
    session.roles.includes("owner") &&
    (write === "all" || write.includes(document.branchId)) &&
    document.credits === null &&
    document.status === "accepted" &&
    !hasOpenVoid(document)
  );
}

/** Why it can only be credited. Null while it can be voided. */
export function whyNotVoid(
  { issueDate }: Pick<SalesDocument, "issueDate">,
  /** Whether the customer got it, and its credit notes. */
  { delivered, notes }: { delivered: boolean; notes: Pick<SalesDocument, "status">[] },
  today: string,
): string | null {
  if (delivered) return "Ya se imprimió para el cliente";
  // Also those that SUNAT has not answered yet.
  if (notes.some(({ status }) => !isInvalid(status))) return "Tiene una nota de crédito";
  return canVoidOn(today, issueDate) ? null : `Ya pasaron ${VOID_DAYS} días`;
}

export const lastDayToVoid = (issueDate: string) =>
  formatDate(new Date(Date.parse(issueDate) + VOID_DAYS * 86_400_000).toISOString().slice(0, 10));

/** What changes when SUNAT voids it. `movedStock`: only what left with the document comes back with it. */
export function describeEffects(
  { payment, currency, guides }: Pick<SalesDocument, "guides" | "payment" | "currency">,
  movedStock: boolean,
): string[] {
  const effects: string[] = [];
  if (movedStock) {
    effects.push(
      guides.length > 0
        ? "Los productos vuelven al stock, menos los que salieron con una guía de remisión."
        : "Los productos vuelven al stock.",
    );
  } else {
    effects.push("El stock no cambia: este comprobante no lo movió.");
  }
  if (payment && Number(payment.balance) > 0) {
    effects.push(`El cliente deja de deberte ${formatMoney(payment.balance, currency)}.`);
  }
  if (payment && Number(payment.paid) > 0) {
    effects.push(`Queda por devolverle al cliente ${formatMoney(payment.paid, currency)}.`);
  }
  return effects;
}

const STILL_VALID = "El comprobante sigue valiendo, con su stock y su deuda.";

/** How the last void goes, and what to do. `sending`: undefined while it is not known. */
export function describeVoid(status: VoidStatus, sending: Sending | undefined): { title: string; help: string } {
  if (status === "done") return { title: "SUNAT lo anuló", help: "El comprobante ya no tiene validez." };
  if (status === "refused") {
    return { title: "SUNAT no aceptó la anulación", help: `${STILL_VALID} Puedes emitir una nota de crédito.` };
  }
  if (status === "late") {
    return {
      title: "No se anuló",
      help: `${STILL_VALID} Puedes emitir una nota de crédito.`,
    };
  }
  if (status === "needs_fix") {
    return {
      title: "SUNAT no recibió la anulación por un dato errado",
      help: `${STILL_VALID} Avísanos para corregirlo.`,
    };
  }
  const wait = `${STILL_VALID} Eso cambia cuando SUNAT lo anule.`;
  const title = "Anulación en curso";
  // SUNAT may already have it.
  const next = status === "pending" ? "La enviaremos" : "Le volveremos a preguntar";
  if (sending === "paused") return { title, help: `${wait} ${next} cuando se reanude el envío.` };
  if (sending === "not_ready") return { title, help: `${wait} ${next} cuando la conexión con SUNAT esté lista.` };
  return { title, help: wait };
}

const SENT: Record<string, string> = {
  voided: "SUNAT lo anuló",
  refused: "SUNAT no aceptó anularlo",
  late: "No se envió: ya había pasado el plazo",
  processing: "SUNAT la recibió y la está revisando",
  not_reported: "SUNAT no la recibió",
  account_blocked: "SUNAT no aceptó el usuario SOL o el certificado",
  already_registered: "SUNAT ya tenía una anulación con ese número",
  not_found: "SUNAT todavía no lo anula",
  unknown: "No sabemos si SUNAT la recibió",
};

/** What was done to void it and what came back. */
export const describeVoidAttempt = ({ kind, outcome }: { kind: "send" | "lookup"; outcome: string | null }) => ({
  action: kind === "send" ? "Envío" : "Consulta",
  result:
    outcome === null
      ? "Sin respuesta todavía"
      : kind === "lookup" && outcome === "processing"
        ? "SUNAT todavía la está revisando"
        : (SENT[outcome] ?? outcome),
});
