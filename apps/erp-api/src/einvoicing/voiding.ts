/**
 * What to do with a void after each thing SUNAT says. Only rules, like `sending.ts`: see "A void is its own
 * record" in docs/erp/einvoicing.md.
 */
import type { SendOutcome, VoidOutcome } from "./provider";
import { type Decision, IN_FLIGHT_MS, type PastAttempt, type Step, type WaitingStatus } from "./sending";

/** Days after that of the document in which it can be voided (R11). */
export const VOID_DAYS = 7;

/** Whether a notice of `today` is on time. Both are days in Lima. */
export const canVoidOn = (today: string, issueDate: string) =>
  Date.parse(today) - Date.parse(issueDate) <= VOID_DAYS * 86_400_000;

/** `late`: it was not sent, because the days ran out. */
export type VoidStepOutcome = VoidOutcome | { kind: "late" } | Extract<SendOutcome, { kind: "not_reported" }>;
type VoidDecision = Omit<Decision, "status"> & {
  status: Exclude<WaitingStatus, "sending"> | "needs_fix" | "done" | "refused" | "late";
};

export type VoidSituation = {
  status: WaitingStatus;
  /** Oldest first, without the one being decided. */
  past: PastAttempt[];
  /** SUNAT says if the document is voided. Only of facturas. */
  canLookUp: boolean;
  now: Date;
};

const lastSendIndex = (past: PastAttempt[]) => past.findLastIndex(({ kind }) => kind === "send");
const lastSend = (past: PastAttempt[]): PastAttempt | undefined => past[lastSendIndex(past)];
/** SUNAT may have voided it, or may still do it, with a notice whose result it never gave. */
export const mayBeThere = (past: PastAttempt[]) =>
  past.some(({ kind, outcome, ticket, what }) => {
    if (outcome === "already_registered") return what === "document" || kind === "lookup";
    return kind === "send" && (outcome === null || outcome === "unknown" || (outcome === "processing" && !ticket));
  });
const hadTime = (past: PastAttempt[], now: Date) => now.getTime() - (lastSend(past)?.at.getTime() ?? 0) >= IN_FLIGHT_MS;
/** The last notice has nothing more to say: SUNAT already had it, or its document, or refused it. */
const isSpent = (past: PastAttempt[]) =>
  past
    .slice(Math.max(lastSendIndex(past), 0))
    .some(({ outcome }) => outcome === "already_registered" || outcome === "refused");

/** With which to ask for the last notice. */
export const ticketOf = (past: PastAttempt[]) => (isSpent(past) ? undefined : lastSend(past)?.ticket);

/** SUNAT answers a notice in minutes, but one with a ticket is for sure in its line. */
export const TICKET_MS = 24 * 60 * 60_000;
/** Less than the time between two tries, or nobody could ever close one that SUNAT does not answer. */
export const NO_ANSWER_MS = 30 * 60_000;

/**
 * Until when SUNAT may still void the document with what it has, whatever its portal shows now. Null when it has
 * nothing: it refused every notice, or none was sent.
 */
export function inSunatUntil({ status, past }: { status: string; past: PastAttempt[] }): Date | null {
  // In these two it does not have the last one, though its ticket is still here.
  const inLine = status !== "needs_fix" && status !== "pending" && ticketOf(past) !== undefined;
  if (inLine) return new Date((lastSend(past)?.at.getTime() ?? 0) + TICKET_MS);
  if (!mayBeThere(past)) return null;
  const arrived = past.findLast(
    ({ kind, outcome }) => kind === "send" && (outcome === null || outcome === "unknown" || outcome === "processing"),
  );
  return new Date((arrived?.at.getTime() ?? 0) + NO_ANSWER_MS);
}

/** `pending` is only for what SUNAT does not have. */
export function firstVoidStep({ status, past, canLookUp, now }: VoidSituation): Step {
  const sent = lastSend(past);
  if (!sent || status === "pending") return { do: "send" };
  if (ticketOf(past) || canLookUp) return { do: "lookup" };
  // The same notice again: SUNAT takes it, or says that it already has it.
  if (hadTime(past, now)) return { do: "send" };
  return { do: "wait", until: new Date(sent.at.getTime() + IN_FLIGHT_MS) };
}

/**
 * Another notice, with another number, when SUNAT does not have the last one or says nothing more about it. One too
 * many does no harm: its answer is about the document.
 */
export function needsNewNotice({ status, past }: VoidSituation, signedWithCurrentAccount: boolean): boolean {
  if (!lastSend(past) || isSpent(past) || !signedWithCurrentAccount) return true;
  if (status !== "pending") return false;
  const { outcome, retryable } = past.at(-1) as PastAttempt;
  return outcome === "not_reported" && !retryable;
}

export function afterVoid(
  step: "send" | "lookup",
  outcome: VoidStepOutcome,
  { status, past, canLookUp, now }: VoidSituation,
): VoidDecision {
  const lookup = step === "lookup";
  // An earlier notice may have arrived, or this one is already there: nothing here says otherwise.
  const asBefore = lookup ? (status === "processing" ? status : "unknown") : mayBeThere(past) ? "unknown" : "pending";
  switch (outcome.kind) {
    case "voided":
      return { status: "done", next: "stop" };
    case "late":
      return { status: "late", next: "stop" };
    case "refused":
      // It may only be about this delivery, too late, while an earlier one is still being processed.
      if (mayBeThere(past) && !past.some((attempt) => attempt.outcome === "refused")) {
        return { status: "unknown", next: "later" };
      }
      return { status: "refused", next: "stop" };
    case "processing":
      return { status: "processing", next: "later" };
    case "not_reported":
      if (outcome.retryable) return { status: asBefore, next: "later" };
      // Refused for the certificate: the same void goes in another notice, once there is a good one.
      if ("accountProblem" in outcome) return { status: "pending", next: "stop", pause: true };
      return { status: "needs_fix", next: "stop" };
    case "account_blocked":
      // The lookup is another service, whose login may fail alone: the sending goes on.
      return lookup ? { status: asBefore, next: "later" } : { status: asBefore, next: "stop", pause: true };
    case "already_registered":
      if (outcome.what === "document") {
        return canLookUp ? { status: "unknown", next: "lookup" } : { status: "done", next: "stop" };
      }
      // When its own ticket says it, the first of two deliveries of the same notice is there.
      return { status: lookup ? "unknown" : asBefore, next: "later" };
    case "not_found":
      return { status: "unknown", next: hadTime(past, now) ? "send" : "later" };
    case "unknown":
      return { status: "unknown", next: "later" };
  }
}
