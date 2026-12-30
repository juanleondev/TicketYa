/**
 * What to do with a despatch guide after each thing SUNAT says. Only rules, like `sending.ts`. SUNAT answers a
 * guide with a ticket, and a guide cannot be asked for by its number: see "Sending a guide" in
 * docs/erp/einvoicing.md.
 */
import type { GuideSendOutcome, GuideTicketOutcome } from "./guide";
import type { SendOutcome } from "./provider";
import {
  afterSend,
  type Decision,
  IN_FLIGHT_MS,
  mayStillBeThere,
  needsNewFile,
  type PastAttempt,
  type Step,
  type WaitingStatus,
} from "./sending";
import { NO_ANSWER_MS, TICKET_MS } from "./voiding";

/** Days after its issue date to send it (R17). */
const DAYS_TO_SEND_GUIDE = 1;

/** Last Lima day on which SUNAT takes it. What goes later is not a guide. */
export const lastGuideDay = (issueDate: string) =>
  new Date(Date.parse(issueDate) + DAYS_TO_SEND_GUIDE * 86_400_000).toISOString().slice(0, 10);

/** As it is saved. A guide that was received is still being processed. */
export type GuideOutcome =
  | Exclude<GuideSendOutcome, { kind: "received" }>
  | Exclude<GuideTicketOutcome, { kind: "processing" }>
  | { kind: "processing"; ticket?: string }
  /** It was not sent, because its last day had passed. */
  | { kind: "late" };
type GuideDecision = Omit<Decision, "status"> & { status: Decision["status"] | "expired" };

export type GuideSituation = {
  status: WaitingStatus;
  /** Oldest first, without the one being decided. */
  past: PastAttempt[];
  hashes: string[];
  now: Date;
};

const hadTime = (sentAt: Date, now: Date) => now.getTime() - sentAt.getTime() >= IN_FLIGHT_MS;

/**
 * After which the ticket is of no more use. One that says that the guide was accepted or rejected is asked for again, if
 * its answer came when another worker already had the guide.
 */
const isOver = ({ outcome, ended, accountProblem }: PastAttempt) =>
  outcome === "already_registered" ||
  outcome === "not_reported" ||
  (outcome === "account_blocked" && ended === true) ||
  (outcome === "rejected" && accountProblem === true);

/**
 * The same attempts, in the same places, where each send says what its ticket ended in. If SUNAT does not know the
 * ticket once it had the time to, the guide may still be there.
 */
export function withTickets(past: PastAttempt[]): PastAttempt[] {
  const result = [...past];
  let sent = -1;
  for (const [index, attempt] of past.entries()) {
    if (attempt.kind === "send") {
      sent = index;
      continue;
    }
    const send = past[sent];
    if (!send?.ticket) continue;
    if (isOver(attempt)) result[sent] = { ...attempt, kind: "send", at: send.at };
    else if (attempt.outcome === "not_found" && hadTime(send.at, attempt.at)) {
      result[sent] = { kind: "send", at: send.at, outcome: "unknown" };
    }
  }
  return result;
}

const sendsOf = (past: PastAttempt[]) => withTickets(past).filter(({ kind }) => kind === "send");

/** With which to ask for the last send. */
export const guideTicketOf = (past: PastAttempt[]) => sendsOf(past).at(-1)?.ticket;

/** SUNAT may have it, or may still take it. */
export const guideMayBeThere = (past: PastAttempt[]) => mayStillBeThere(sendsOf(past));

/** Until when SUNAT may still take one that it received in time. Null when it has none. */
export function guideInSunatUntil(past: PastAttempt[]): Date | null {
  if (!guideMayBeThere(past)) return null;
  const until = sendsOf(past)
    .filter(({ outcome }) => outcome === null || outcome === "unknown" || outcome === "processing")
    .map(({ at, ticket }) => at.getTime() + (ticket ? TICKET_MS : NO_ANSWER_MS));
  return until.length ? new Date(Math.max(...until)) : null;
}

export function firstGuideStep({ status, past, now }: GuideSituation): Step {
  const sent = sendsOf(past).at(-1);
  if (!sent || status === "pending") return { do: "send" };
  if (sent.ticket) return { do: "lookup" };
  // The same file again: SUNAT takes it, or says that it already has it.
  if (hadTime(sent.at, now)) return { do: "send" };
  return { do: "wait", until: new Date(sent.at.getTime() + IN_FLIGHT_MS) };
}

export const needsNewGuideFile = ({ past }: GuideSituation, signedWithCurrentAccount: boolean) =>
  needsNewFile({ past: sendsOf(past), canLookUp: false }, signedWithCurrentAccount);

export function afterGuide(step: "send" | "lookup", outcome: GuideOutcome, situation: GuideSituation): GuideDecision {
  if (outcome.kind === "late") return { status: "expired", next: "stop" };
  const { hashes, now } = situation;
  const sends = sendsOf(situation.past);
  const lookup = step === "lookup";
  const status = situation.status === "processing" ? "processing" : "unknown";
  if (outcome.kind === "not_found") {
    const sentAt = sends.at(-1)?.at;
    return { status: "unknown", next: !sentAt || hadTime(sentAt, now) ? "send" : "later" };
  }
  // The goods are waiting: often it has already decided.
  if (outcome.kind === "processing" && !lookup) return { status: "processing", next: "lookup" };
  // The waits of sends that failed before are not for this one.
  if (outcome.kind === "processing" && situation.past.at(-1)?.kind === "send") {
    return { status: "processing", next: "later", fresh: true };
  }
  // Nothing was learnt of the ticket. Its login is the one of the sends.
  if (lookup && outcome.kind === "unknown") return { status, next: "later" };
  if (lookup && outcome.kind === "account_blocked" && !("ended" in outcome))
    return { status, next: "stop", pause: true };
  // What a ticket says is of its own send, so only the ones before may have arrived too.
  const past = lookup ? sends.slice(0, -1) : sends;
  return afterSend(outcome as SendOutcome, { past, canLookUp: false, hashes });
}
