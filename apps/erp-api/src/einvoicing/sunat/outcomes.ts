/**
 * What each of SUNAT's codes means for us. This is our reading of its list, still not proven against
 * its service: see "Not proven" in docs/erp/einvoicing.md.
 */
import type { Issue, Payload, SendOutcome, VoidOutcome } from "../provider";
import type { Cdr } from "./cdr";
import type { Answer } from "./soap";

export type Failure = Exclude<Answer, { kind: "result" }>;

const between = (from: number, to: number) => (code: number) => code >= from && code <= to;
const anyOf = (...rules: (number | ((code: number) => boolean))[]) => {
  return (code: number) => rules.some((rule) => (typeof rule === "number" ? rule === code : rule(code)));
};

const isUnavailable = anyOf(100, 109, 110, between(130, 138), 200, 303, 304);
/** Login, permissions, and the certificate when it comes as a fault. */
const isAccount = anyOf(between(101, 106), between(111, 113), 154, 2107, between(2325, 2328));
const isRegistered = anyOf(402, 1033, 1084, 2109, 2223, 2282, 2403, 2657);
const isRegisteredInvalid = anyOf(1032, 2987);
const isWrongFile = anyOf(between(151, 161), between(300, 306), between(1000, 1999));
export const isAccepted = anyOf(0, between(4000, 9999));
const isRejected = between(2000, 3999);

const isVoidedDocument = anyOf(2106, 2323);
const isRepeatedNotice = anyOf(2324, isRegistered);
/** The deadline passed, or the document is of a kind that cannot be voided. */
const isRefused = anyOf(2374, 2376, 2379, 2398, 2957, 2958);

const NO_ANSWER: Issue = { code: "NO_ANSWER", message: "SUNAT no respondió" };
export const UNREADABLE: Issue = { code: "UNREADABLE", message: "No se pudo leer la respuesta de SUNAT" };

function issueOf(failure: Failure): Issue {
  if (failure.kind === "fault") return { code: failure.code || "FAULT", message: failure.message };
  return failure.kind === "http"
    ? { code: `HTTP_${failure.status}`, message: `SUNAT respondió con el error HTTP ${failure.status}` }
    : NO_ANSWER;
}

/** -1: the failure has no code of SUNAT. */
const codeOf = (failure: Failure) => (failure.kind === "fault" && failure.code ? Number(failure.code) : -1);

function isBlocked(failure: Failure): boolean {
  if (failure.kind === "http") return failure.status === 401 || failure.status === 403;
  return isAccount(codeOf(failure));
}
const isTryLater = (failure: Failure) =>
  failure.kind === "http" ? failure.status === 429 : isUnavailable(codeOf(failure));

/** A lookup that failed says nothing about the document. */
export function lookupFailure(failure: Failure): { kind: "account_blocked" | "unknown"; issues: Issue[] } {
  return { kind: isBlocked(failure) ? "account_blocked" : "unknown", issues: [issueOf(failure)] };
}

/** `sendBill` answered without a CDR. */
export function sendFailure(failure: Failure): SendOutcome {
  const issues = [issueOf(failure)];
  const code = codeOf(failure);
  if (isBlocked(failure)) return { kind: "account_blocked", issues };
  if (isTryLater(failure)) return { kind: "not_reported", retryable: true, issues };
  if (code === 140) return { kind: "processing" };
  if (isRegistered(code) || isRegisteredInvalid(code)) {
    return { kind: "already_registered", invalid: isRegisteredInvalid(code), issues };
  }
  if (isWrongFile(code)) return { kind: "not_reported", retryable: false, issues };
  if (isRejected(code)) return { kind: "rejected", issues, receipt: null };
  return { kind: "unknown", issues };
}

/** The CDR of a document. `payload`: the file it answers, when we have just sent it. */
export function cdrOutcome(cdr: Cdr, payload?: Payload): SendOutcome {
  const { code, issue, observations, receipt } = cdr;
  if (isAccepted(code)) {
    const registered = { ...cdr.registered, hash: payload?.hash ?? cdr.registered.hash };
    const own = code === 0 ? [] : [issue];
    return { kind: "accepted", registered, observations: [...own, ...observations], receipt };
  }
  if (isRejected(code)) return { kind: "rejected", issues: [issue, ...observations], receipt };
  return sendFailure({ kind: "fault", ...issue });
}

/** `sendSummary` answered without a ticket. */
export function voidFailure(failure: Failure): VoidOutcome {
  const issues = [issueOf(failure)];
  if (isBlocked(failure)) return { kind: "account_blocked", issues };
  if (isTryLater(failure)) return { kind: "not_reported", retryable: true, issues, receipt: null };
  return voidCode(codeOf(failure), issues, null);
}

/** The CDR of a notice. */
export function voidCdrOutcome({ code, issue, observations, receipt }: Cdr): VoidOutcome {
  return isAccepted(code) ? { kind: "voided", receipt } : voidCode(code, [issue, ...observations], receipt);
}

function voidCode(code: number, issues: Issue[], receipt: Cdr["receipt"] | null): VoidOutcome {
  if (isVoidedDocument(code)) return { kind: "already_registered", what: "document", issues };
  if (isRepeatedNotice(code)) return { kind: "already_registered", what: "notice", issues };
  if (isRefused(code)) return { kind: "refused", issues, receipt };
  if (isWrongFile(code) || isRejected(code)) return { kind: "not_reported", retryable: false, issues, receipt };
  return { kind: "unknown", issues };
}
