/**
 * What each of SUNAT's codes means for us. This is our reading of its list, proven only in part against
 * its test service: see "Not proven" in docs/erp/einvoicing.md.
 */
import type { GuideSendOutcome, GuideTicketOutcome } from "../guide";
import type { Issue, Payload, SendOutcome, VoidOutcome } from "../provider";
import type { Cdr } from "./cdr";
import type { RestFailure } from "./guide-rest";
import type { Answer } from "./soap";

export type Failure = Exclude<Answer, { kind: "result" }>;

const between = (from: number, to: number) => (code: number) => code >= from && code <= to;
const anyOf = (...rules: (number | ((code: number) => boolean))[]) => {
  return (code: number) => rules.some((rule) => (typeof rule === "number" ? rule === code : rule(code)));
};

/** Not 0136, 0137 nor 0253: there SUNAT may have the document, and only its answer got lost. */
const isUnavailable = anyOf(100, 109, 110, between(130, 135), 138, 200, 201, 250, 251, 303, 304);
/** Login, permissions, and the company's own problems when they come as a fault. */
/** The company is not active, not found at its address or not allowed to issue, or its certificate is wrong. */
const isCompany = anyOf(between(2010, 2012), 2104, 2107, between(2325, 2328));
const isAccount = anyOf(between(101, 106), between(111, 113), 154, isCompany);
const isRegistered = anyOf(402, 1033, 1084, 2109, 2223, 2282, 2403, 2657);
const isRegisteredInvalid = anyOf(1032, 2987);
/** 0403 and 0404: a note of a document that SUNAT does not have, or rejected. */
const isWrongFile = anyOf(between(151, 161), between(202, 204), 252, between(300, 306), 403, 404, between(1000, 1999));
export const isAccepted = anyOf(0, between(4000, 9999));
const isRejected = between(2000, 3999);

const isVoidedDocument = anyOf(2106, 2323, isRegisteredInvalid);
const isRepeatedNotice = anyOf(2324, isRegistered);
/** The deadline passed, or the document is of a kind that cannot be voided. */
const isRefused = anyOf(2374, 2376, 2379, 2398, 2957, 2958);

const NO_ANSWER: Issue = { code: "NO_ANSWER", message: "SUNAT no respondió" };
export const UNREADABLE: Issue = { code: "UNREADABLE", message: "No se pudo leer la respuesta de SUNAT" };

function issueOf(failure: Failure): Issue {
  if (failure.kind === "fault") return { code: failure.code || "FAULT", message: failure.message };
  if (failure.kind === "http" && failure.status < 400) return UNREADABLE;
  return failure.kind === "http"
    ? { code: `HTTP_${failure.status}`, message: `SUNAT respondió con el error HTTP ${failure.status}` }
    : NO_ANSWER;
}

/** -1: the failure has no code of SUNAT. */
const codeOf = (failure: Failure) => (failure.kind === "fault" && failure.code ? Number(failure.code) : -1);

/** The HTTP status only counts when SUNAT gives no code of its own. */
const statusOf = (failure: Failure) => (failure.kind !== "no_answer" && codeOf(failure) === -1 ? failure.status : 0);
const isBlocked = (failure: Failure) => [401, 403].includes(statusOf(failure)) || isAccount(codeOf(failure));
const isTryLater = (failure: Failure) => statusOf(failure) === 429 || isUnavailable(codeOf(failure));
const accountProblem = (code: number) => (isCompany(code) ? { accountProblem: true as const } : {});

/** A lookup that failed says nothing about the document. */
export function lookupFailure(failure: Failure): { kind: "account_blocked" | "unknown"; issues: Issue[] } {
  return { kind: isBlocked(failure) ? "account_blocked" : "unknown", issues: [issueOf(failure)] };
}

/** `sendBill` answered without a CDR. */
export function sendFailure(failure: Failure): Exclude<SendOutcome, { kind: "accepted" }> {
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
  // "Already registered" comes before: read as a rejection, it would issue a second factura for the sale.
  if (isRejected(code) && !isRegistered(code) && !isRegisteredInvalid(code)) {
    return { kind: "rejected", issues: [issue, ...observations], receipt, ...accountProblem(code) };
  }
  return { ...sendFailure({ kind: "fault", status: 200, ...issue }), receipt };
}

/** `sendSummary` answered without a ticket. */
export function voidFailure(failure: Failure): VoidOutcome {
  const issues = [issueOf(failure)];
  if (isBlocked(failure)) return { kind: "account_blocked", issues };
  if (isTryLater(failure)) return { kind: "not_reported", retryable: true, issues, receipt: null };
  if (codeOf(failure) === 140) return { kind: "processing" };
  return voidCode(codeOf(failure), issues, null);
}

/** The ticket brought an error code instead of a CDR. */
export function ticketFailure(issue: Issue): VoidOutcome {
  const code = /^\d{1,4}$/.test(issue.code) ? Number(issue.code) : -1;
  if (isAccount(code)) return { kind: "account_blocked", issues: [issue] };
  // SUNAT could not answer now, which says nothing about the notice.
  if (isUnavailable(code)) return { kind: "unknown", issues: [issue] };
  return voidCode(code, [issue], null);
}

/** The CDR of a notice. `done`: the ticket says that it was processed without errors. */
export function voidCdrOutcome({ code, issue, observations, receipt }: Cdr, done: boolean): VoidOutcome {
  if (isAccepted(code) && !done) return { kind: "unknown", issues: [issue, ...observations], receipt };
  return isAccepted(code) ? { kind: "voided", receipt } : voidCode(code, [issue, ...observations], receipt);
}

function voidCode(code: number, issues: Issue[], receipt: Cdr["receipt"] | null): VoidOutcome {
  const kept = receipt ? { receipt } : {};
  if (isVoidedDocument(code)) return { kind: "already_registered", what: "document", issues, ...kept };
  if (isRepeatedNotice(code)) return { kind: "already_registered", what: "notice", issues, ...kept };
  if (isRefused(code)) return { kind: "refused", issues, receipt };
  if (isWrongFile(code) || isRejected(code)) {
    return { kind: "not_reported", retryable: false, issues, receipt, ...accountProblem(code) };
  }
  return { kind: "unknown", issues, ...kept };
}

/** What SUNAT's service of guides says is wrong, wherever it writes it. Empty if it says nothing. */
export function guideErrors(body: object | null, status: number): Issue[] {
  const { error, errors, cod, msg } = (body ?? {}) as Record<string, unknown>;
  const list = [...(Array.isArray(errors) ? errors : []), error].flatMap((entry) => {
    if (typeof entry !== "object" || !entry) return [];
    const { numError, codError, cod, desError, msg } = entry as Record<string, unknown>;
    return guideIssue(numError ?? codError ?? cod, desError ?? msg, status);
  });
  // Outside the list, `cod` repeats the HTTP status, which is not one of SUNAT's codes.
  return list.length ? list : guideIssue(Number(cod) === status ? null : cod, msg, status);
}

function guideIssue(cod: unknown, msg: unknown, status: number): Issue[] {
  const text = typeof cod === "string" || typeof cod === "number" ? String(cod).trim() : "";
  const isCode = /^\d{1,4}$/.test(text) && Number(text) !== 0;
  const message = typeof msg === "string" ? msg.trim().slice(0, 500) : "";
  if (!isCode && !message) return [];
  return [{ code: isCode ? text.padStart(4, "0") : `HTTP_${status}`, message }];
}

export const isUnknownTicket = ({ code }: Issue) => code === "0127";

type NotReceived = Exclude<GuideSendOutcome, { kind: "received" }>;

/** The order of the table in docs/erp/einvoicing.md, for when SUNAT gives several codes at once. */
const ORDER = ["already_registered", "processing", "account_blocked", "not_reported", "rejected", "unknown"];
/** Within a kind, first the one that lets nothing go ahead, or that may go again. */
const isFirst = (outcome: object) =>
  ("invalid" in outcome && outcome.invalid) || ("retryable" in outcome && outcome.retryable);

/** SUNAT gave no ticket, or the ticket ended without a CDR. */
export function guideSendFailure(failure: RestFailure): NotReceived {
  if (failure.kind === "no_answer") return { kind: "unknown", issues: failure.issues };
  if (failure.kind === "no_token") {
    const { refused, issues } = failure;
    return refused ? { kind: "account_blocked", issues } : { kind: "not_reported", retryable: true, issues };
  }
  const { status } = failure;
  const issues = failure.issues.length ? failure.issues : [issueOf({ kind: "http", status })];
  // From 4000 on they are observations, which stop nothing.
  const outcomes = issues
    .filter(({ code }) => /^[0-3]\d{3}$/.test(code))
    .map(({ code, message }) => sendFailure({ kind: "fault", status, code, message }));
  const rank = (outcome: SendOutcome) => ORDER.indexOf(outcome.kind) - (isFirst(outcome) ? 0.5 : 0);
  const [first] = outcomes.sort((a, b) => rank(a) - rank(b));
  // "In process" says nothing without a ticket to ask for.
  if (first) return first.kind === "processing" ? { kind: "unknown", issues } : { ...first, issues };
  if (status === 401 || status === 403) return { kind: "account_blocked", issues };
  // It answered that it does not take it, without saying why: the same file may go later.
  if (status >= 400 && status < 500 && status !== 408) return { kind: "not_reported", retryable: true, issues };
  return { kind: "unknown", issues };
}

/** A ticket that could not be asked for says nothing about the guide. */
export function guideLookupFailure(failure: RestFailure): GuideTicketOutcome {
  const issues =
    failure.issues.length || failure.kind !== "error" ? failure.issues : [issueOf({ ...failure, kind: "http" })];
  if (failure.kind === "no_token") return { kind: failure.refused ? "account_blocked" : "unknown", issues };
  if (failure.kind === "no_answer") return { kind: "unknown", issues };
  if (failure.status === 401 || failure.status === 403) return { kind: "account_blocked", issues };
  // Only if SUNAT itself says it: a 404 without its text may be of a proxy in front of it.
  const isUnknown = issues.some(isUnknownTicket) || (failure.status === 404 && failure.issues.length > 0);
  return { kind: isUnknown ? "not_found" : "unknown", issues };
}
