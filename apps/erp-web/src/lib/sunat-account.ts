import type { SunatAccountResponse } from "@ticketya/erp-api/schemas/sunat-account";
import { toLimaDateString } from "@ticketya/shared";
import { formatDate } from "./dates";

export type SunatAccount = SunatAccountResponse["sunatAccount"];

/** What the owner has to do before anything can be sent again. */
export function describeProblem({ problem, certificate }: SunatAccount): string | null {
  switch (problem) {
    case null:
      return null;
    case "expired":
      return `Tu certificado venció el ${lastDay(certificate)}. Sube uno vigente.`;
    case "ruc_changed":
      return "Cambiaste el RUC de tu empresa. Registra el certificado y el usuario SOL del RUC nuevo.";
    case "unreadable":
      return "No se pueden leer los datos que guardaste. Registra otra vez tu certificado y tu usuario SOL.";
  }
}

/** Then neither can be changed alone: the other one is of another RUC, or lost. */
export const needsBoth = ({ problem }: SunatAccount) => problem === "ruc_changed" || problem === "unreadable";

export const lastDay = ({ validTo }: SunatAccount["certificate"]) => formatDate(toLimaDateString(new Date(validTo)));

const WARN_DAYS = 30;

/** Getting another one takes days: say it a month before. Null when it is not close, or already over. */
export function expiresSoon({ validTo }: SunatAccount["certificate"], now = new Date()): string | null {
  const day = (date: Date) => Date.parse(toLimaDateString(date)) / 86_400_000;
  const days = day(new Date(validTo)) - day(now);
  if (new Date(validTo) < now || days > WARN_DAYS) return null;
  return days === 0 ? "Vence hoy" : days === 1 ? "Vence mañana" : `Vence en ${days} días`;
}
