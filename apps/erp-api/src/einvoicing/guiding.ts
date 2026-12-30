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

/** Days after its issue date to send it (R17). */
const DAYS_TO_SEND_GUIDE = 1;

/** Last Lima day on which SUNAT takes it. What goes later is not a guide. */
export const lastGuideDay = (issueDate: string) =>
  new Date(Date.parse(issueDate) + DAYS_TO_SEND_GUIDE * 86_400_000).toISOString().slice(0, 10);

/** As it is saved. A guide that was received is still being processed. */
export type GuideOutcome =
  | Exclude<GuideSendOutcome, { kind: "received" }>
  | Exclude<GuideTicketOutcome, { kind: "processing" }>
  | { kind: "processing"; ticket?: string };

export type GuideSituation = {
  status: WaitingStatus;
  /** Oldest first, without the one being decided. */
  past: PastAttempt[];
  hashes: string[];
  now: Date;
};

/** Of a ticket that has nothing more to say. */
const ENDS = ["already_registered", "not_reported", "rejected"];

/**
 * The same attempts, in the same places, where each send says what its ticket ended in. One that SUNAT does not know,
 * or that blames the login again after the owner fixed it, is no longer of use, but the guide may be there.
 */
export function withTickets(past: PastAttempt[]): PastAttempt[] {
  const result = [...past];
  let sent = -1;
  let blocked = 0;
  for (const [index, attempt] of past.entries()) {
    if (attempt.kind === "send") {
      sent = index;
      blocked = 0;
      continue;
    }
    const send = past[sent];
    if (!send?.ticket || attempt.outcome === null) continue;
    if (attempt.outcome === "account_blocked") blocked++;
    if (ENDS.includes(attempt.outcome)) result[sent] = { ...attempt, kind: "send", at: send.at };
    else if (attempt.outcome === "not_found" || blocked > 1) {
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

const hadTime = (sentAt: Date, now: Date) => now.getTime() - sentAt.getTime() >= IN_FLIGHT_MS;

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

export function afterGuide(step: "send" | "lookup", outcome: GuideOutcome, situation: GuideSituation): Decision {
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
  // Nothing was learnt of the ticket. Its login is the one of the sends.
  if (lookup && outcome.kind === "unknown") return { status, next: "later" };
  if (lookup && outcome.kind === "account_blocked") return { status, next: "stop", pause: true };
  // What a ticket says is of its own send, so only the ones before may have arrived too.
  const past = lookup ? sends.slice(0, -1) : sends;
  return afterSend(outcome as SendOutcome, { past, canLookUp: false, hashes });
}
