/**
 * What to do with a document after each thing SUNAT says. Only rules, without database or calls: the
 * worker that follows them is `services/sunat-sending.ts`. They are explained in "Sending, errors and
 * timeouts" of docs/erp/einvoicing.md.
 */
import type { Registered, SendOutcome, StatusOutcome, VoidOutcome } from "./provider";

/** Days after the issue date to send each type and its credit notes: R1 and R2 in docs/erp/einvoicing.md. */
export const DAYS_TO_SEND = { factura: 3, boleta: 5, factura_credit_note: 3, boleta_credit_note: 5 };

/** Last Lima day on which SUNAT takes a document. In SQL, `lastDay` of `services/sunat-deadlines.ts`. */
export const lastDayOf = ({ type, issueDate }: { type: keyof typeof DAYS_TO_SEND; issueDate: string }) =>
  new Date(Date.parse(issueDate) + DAYS_TO_SEND[type] * 86_400_000).toISOString().slice(0, 10);

/** States the sending works on. In the others there is nothing to do, or a person must act. */
export const WAITING_STATUSES = ["pending", "sending", "processing", "unknown"] as const;
export type WaitingStatus = (typeof WAITING_STATUSES)[number];
type SettledStatus = "accepted" | "rejected" | "voided" | "conflict" | "needs_fix";

/** An earlier call. `outcome` is null when its answer was never saved. */
export type PastAttempt = {
  kind: "send" | "lookup";
  at: Date;
  outcome: (SendOutcome | StatusOutcome | VoidOutcome)["kind"] | null;
  /** Of `not_reported`. */
  retryable?: boolean;
  /** Of `already_registered`. */
  invalid?: boolean;
  /** Of `already_registered`, in a void. */
  what?: "document" | "notice";
  /** Of `rejected`: refused for the company or its certificate, not for the document. */
  accountProblem?: boolean;
  /** Of `account_blocked`, when asking for a ticket: it is what the ticket ended in. */
  ended?: boolean;
  /** With which to ask about it later, for what SUNAT does not answer at once. */
  ticket?: string;
};

/** A send that got no answer may still be on its way for this long. */
export const IN_FLIGHT_MS = 5 * 60_000;

export type Situation = {
  status: WaitingStatus;
  /** Oldest first, without the one being decided. */
  past: PastAttempt[];
  /** SUNAT can be asked about it. */
  canLookUp: boolean;
  /** Of every file we signed for it. */
  hashes: string[];
  total: string;
  issueDate: string;
  /** Number of the customer's document. Null in a boleta without customer. */
  customerId: string | null;
  /** Issued again after restoring a backup, with the number that TicketYa knew: the file that SUNAT has is another one. */
  recovered?: { knowsDate: boolean };
  now: Date;
};

export type Step = { do: "send" | "lookup" } | { do: "wait"; until: Date };

export type Decision = {
  status: SettledStatus | Exclude<WaitingStatus, "sending">;
  /** `send` and `lookup`: at once. `later`: try again after a while. `stop`: it is settled, or a person must act. */
  next: "send" | "lookup" | "later" | "stop";
  /** The waits for the next tries start again from the shortest: this is about something new. */
  fresh?: true;
  /** Stop the sending of the whole business: the next documents would fail too. */
  pause?: true;
};

const mayArrive = ({ kind, outcome }: PastAttempt) =>
  // `accepted`: the answer came when another worker already had the document, so it settled nothing.
  kind === "send" && (outcome === null || ["unknown", "processing", "accepted"].includes(outcome));
const lastSend = (past: PastAttempt[]) => past.findLast(({ kind }) => kind === "send");

/** One of our files may be what SUNAT has under the number. */
const mayBeOurs = (past: PastAttempt[]) => past.some(mayArrive);

/** Whether one that may have arrived has not been ruled out by asking SUNAT once it had the time to arrive. */
export function mayStillBeThere(past: PastAttempt[]): boolean {
  let sentAt: Date | null = null;
  for (const attempt of past) {
    if (mayArrive(attempt)) sentAt = attempt.at;
    if (sentAt && attempt.outcome === "not_found" && hadTime(sentAt, attempt.at)) sentAt = null;
  }
  return sentAt !== null;
}

const hadTime = (sentAt: Date, now: Date) => now.getTime() - sentAt.getTime() >= IN_FLIGHT_MS;

/** How a run starts. */
export function firstStep({ status, past, canLookUp, now }: Situation): Step {
  const sent = lastSend(past);
  if (!sent) return { do: "send" };
  if (canLookUp) return { do: "lookup" };
  if (status === "pending" || hadTime(sent.at, now)) return { do: "send" };
  return { do: "wait", until: new Date(sent.at.getTime() + IN_FLIGHT_MS) };
}

/**
 * A new file is signed for the first send, after a correction, or with a new certificate; otherwise the same one goes
 * again. One that may have arrived is looked up before. Where it cannot be, the new file is safe too: if SUNAT has the
 * first one, it answers that the number is already registered.
 */
export function needsNewFile(
  { past, canLookUp }: Pick<Situation, "past" | "canLookUp">,
  signedWithCurrentAccount: boolean,
): boolean {
  const sent = lastSend(past);
  if (!sent) return true;
  if (canLookUp && mayStillBeThere(past)) return false;
  return !signedWithCurrentAccount || (sent.outcome === "not_reported" && sent.retryable === false);
}

/** Position in `past` of the send whose file SUNAT has, or else of the last one. */
export function winningSend(past: PastAttempt[]): number {
  const refused = ["already_registered", "not_reported", "account_blocked"];
  const last = past.findLastIndex(
    ({ kind, outcome, accountProblem }) => kind === "send" && !accountProblem && !refused.includes(outcome ?? ""),
  );
  return last >= 0 ? last : past.findLastIndex(({ kind }) => kind === "send");
}

/**
 * Position in `past` of the answer that settled the document as it is, or -1. The CDR of any other answer is
 * of something else: a refused resend, or whoever else has the number.
 */
export function decidingAnswer(status: string, past: PastAttempt[]): number {
  const wanted = {
    accepted: "accepted",
    voided: "accepted",
    rejected: "rejected",
    // Closed by hand after it.
    superseded: "rejected",
    cancelled: "rejected",
  }[status];
  return wanted ? past.findLastIndex(({ outcome }) => outcome === wanted) : -1;
}

export function afterSend(
  outcome: SendOutcome,
  { past, canLookUp, hashes }: Pick<Situation, "past" | "canLookUp" | "hashes">,
): Decision {
  // An earlier send may have arrived, and this answer says nothing about that one.
  const notNow = mayStillBeThere(past) ? "unknown" : "pending";
  switch (outcome.kind) {
    case "accepted": {
      const { hash } = outcome.registered;
      return settled(hash && !hashes.includes(hash) ? "conflict" : "accepted");
    }
    case "rejected":
      // Refused for the certificate, not for what it says: the first one may still be accepted.
      if (outcome.accountProblem && mayStillBeThere(past)) return { status: "unknown", next: "stop", pause: true };
      return { ...settled("rejected"), ...(outcome.accountProblem && { pause: true }) };
    case "processing":
      return { status: "processing", next: "later" };
    case "not_reported":
      return outcome.retryable ? { status: notNow, next: "later" } : settled("needs_fix");
    case "account_blocked":
      return { status: notNow, next: "stop", pause: true };
    case "already_registered":
      // Ask whose it is. Where that is not possible, it can only be told by what we had sent.
      return canLookUp ? { status: "unknown", next: "lookup" } : registeredAs(outcome.invalid, past);
    case "unknown":
      return { status: "unknown", next: "later" };
  }
}

export function afterLookup(outcome: StatusOutcome, situation: Situation): Decision {
  const { past, now } = situation;
  const status = situation.status === "sending" ? "unknown" : situation.status;
  const sent = lastSend(past);
  switch (outcome.kind) {
    case "accepted":
      return settled(isOurs(outcome.registered, situation) ? "accepted" : "conflict");
    case "rejected": {
      if (!mayBeOurs(past)) return settled("conflict");
      return { ...settled("rejected"), ...(outcome.accountProblem && { pause: true }) };
    }
    case "voided":
      // Not by us: only an accepted one can have a void here. Its goods and its debt are still there, and a person settles them.
      return settled("conflict");
    case "processing":
      return { status: "processing", next: "later" };
    case "already_registered":
      return registeredAs(outcome.invalid, past);
    case "account_blocked":
    case "unknown":
      // It may be only the lookups that are refused, so that pauses nothing: if the login fails, the next send says so.
      // In `pending`, SUNAT already said that it does not have it.
      return status === "pending" ? { status, next: "send" } : { status, next: "later" };
    case "not_found":
    case "not_reported": {
      // The send said that SUNAT has one, and the lookup does not show it.
      if (sent?.outcome === "already_registered") return registeredAs(sent.invalid ?? false, past);
      if (status === "pending") return { status, next: "send" };
      if (outcome.kind === "not_reported" && !outcome.retryable) return settled("needs_fix");
      return { status, next: !sent || hadTime(sent.at, now) ? "send" : "later" };
    }
  }
}

const settled = (status: SettledStatus): Decision => ({ status, next: "stop" });

/** Never taken as a new number to issue: that is how a sale ends up with two facturas. */
const registeredAs = (invalid: boolean, past: PastAttempt[]) =>
  settled(mayBeOurs(past) && !invalid ? "accepted" : "conflict");

function isOurs({ hash, total, issueDate, customerId }: Registered, situation: Situation): boolean {
  if (hash && !situation.recovered) return situation.hashes.includes(hash);
  if (customerId !== null && customerId.toUpperCase() !== situation.customerId?.toUpperCase()) return false;
  if (total !== null && Number(total) !== Number(situation.total)) return false;
  const knowsDate = situation.recovered?.knowsDate ?? true;
  if (issueDate !== null && issueDate !== situation.issueDate && knowsDate) return false;
  return (total !== null && issueDate !== null) || mayBeOurs(situation.past);
}

const RETRY_MINUTES = [1, 5, 15, 60];
const OPENS = 7;
const CLOSES = 22;

/** After the first hour, once an hour and only by day, so that the database can sleep. */
export function nextTry(now: Date, tries: number): Date {
  const minutes = RETRY_MINUTES[Math.min(tries, RETRY_MINUTES.length - 1)] as number;
  const next = new Date(now.getTime() + minutes * 60_000);
  if (tries < RETRY_MINUTES.length) return next;
  // Lima is always UTC-5: see `toLimaDateString`.
  const lima = new Date(next.getTime() - 5 * 3_600_000);
  const hour = lima.getUTCHours();
  if (hour >= OPENS && hour < CLOSES) return next;
  if (hour >= CLOSES) lima.setUTCDate(lima.getUTCDate() + 1);
  lima.setUTCHours(OPENS, 0, 0, 0);
  return new Date(lima.getTime() + 5 * 3_600_000);
}
