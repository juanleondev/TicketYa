import { isServiceUnit } from "@ticketya/erp-api/schemas/product-catalogs";
import type { SalesDocument, SalesVoid } from "@ticketya/erp-api/schemas/sales-documents";
import { branchScope, type Session } from "@ticketya/erp-api/session";
import { canVoidOn, VOID_DAYS } from "@ticketya/erp-api/voiding";
import { formatMoney } from "./amounts";
import { formatDate } from "./dates";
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

type Sale = Pick<SalesDocument, "issueDate" | "payment">;

/** Why it can only be credited. Null while it can be voided. */
export function whyNotVoid({ issueDate, payment }: Sale, delivered: boolean, today: string): string | null {
  if (delivered) return "Ya se imprimió para el cliente";
  if (payment && (Number(payment.credited) > 0 || Number(payment.toReturn) > 0)) return "Tiene una nota de crédito";
  return canVoidOn(today, issueDate) ? null : `Ya pasaron ${VOID_DAYS} días`;
}

export const lastDayToVoid = (issueDate: string) =>
  formatDate(new Date(Date.parse(issueDate) + VOID_DAYS * 86_400_000).toISOString().slice(0, 10));

/** Whether it has something that is kept in a warehouse. */
export const hasGoods = ({ lines }: Pick<SalesDocument, "lines">) =>
  lines.some(({ productId, unitSunatCode }) => productId !== null && !isServiceUnit(unitSunatCode));

/** What changes when SUNAT voids it. */
export function describeEffects(
  document: Pick<SalesDocument, "lines" | "guides" | "payment" | "currency" | "customer">,
): string[] {
  const { payment, currency, guides } = document;
  const effects: string[] = [];
  if (hasGoods(document)) {
    effects.push(
      guides.length > 0
        ? "Los productos vuelven al stock, menos los que salieron con una guía de remisión."
        : "Los productos vuelven al stock.",
    );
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
      title: "La anulación no llegó a SUNAT dentro del plazo",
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
  if (sending === "paused") return { title, help: `${wait} La enviaremos cuando se reanude el envío.` };
  if (sending === "not_ready") return { title, help: `${wait} La enviaremos cuando la conexión con SUNAT esté lista.` };
  return { title, help: wait };
}

const SENT: Record<string, string> = {
  voided: "SUNAT lo anuló",
  refused: "SUNAT no aceptó anularlo",
  late: "No se envió: ya había pasado el plazo",
  processing: "SUNAT la recibió y la está revisando",
  not_reported: "SUNAT no la recibió",
  account_blocked: "SUNAT no aceptó el usuario SOL o el certificado",
  already_registered: "SUNAT ya la tenía",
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
