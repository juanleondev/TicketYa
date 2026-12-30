import { describe, expect, it } from "vitest";
import type { Registered } from "../../src/einvoicing/provider";
import {
  afterLookup,
  afterSend,
  decidingAnswer,
  firstStep,
  needsNewFile,
  nextTry,
  type PastAttempt,
  type Situation,
  winningSend,
} from "../../src/einvoicing/sending";

const NOW = new Date("2026-12-30T15:00:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const past = (kind: "send" | "lookup", outcome: PastAttempt["outcome"], minutes = 10, more = {}): PastAttempt => ({
  kind,
  outcome,
  at: ago(minutes),
  ...more,
});
const factura = (more: Partial<Situation> = {}): Situation => ({
  status: "unknown",
  past: [past("send", "unknown")],
  canLookUp: true,
  hashes: ["ours"],
  total: "118.00",
  issueDate: "2026-12-30",
  customerId: "20999999027",
  now: NOW,
  ...more,
});
const boleta = (more: Partial<Situation> = {}) => factura({ canLookUp: false, ...more });
const nothing: Registered = { total: null, customerId: null, issueDate: null, hash: null };
const accepted = (registered: Partial<Registered> = {}) => ({
  kind: "accepted" as const,
  registered: { ...nothing, ...registered },
  observations: [],
  receipt: null,
});
const registered = (invalid = false) => ({ kind: "already_registered" as const, invalid, issues: [] });
const notReported = (retryable: boolean) => ({ kind: "not_reported" as const, retryable, issues: [] });
const unknown = { kind: "unknown" as const, issues: [] };
const blocked = { kind: "account_blocked" as const, issues: [] };
const rejected = { kind: "rejected" as const, issues: [], receipt: null };

describe("first step", () => {
  it("sends one that never left", () => {
    expect(firstStep(factura({ status: "pending", past: [] }))).toEqual({ do: "send" });
  });
  it("asks for a factura before any resend", () => {
    expect(firstStep(factura())).toEqual({ do: "lookup" });
    expect(firstStep(factura({ status: "pending", past: [past("send", "not_reported")] }))).toEqual({ do: "lookup" });
  });
  it("waits five minutes before repeating a boleta that may have arrived", () => {
    expect(firstStep(boleta({ past: [past("send", null, 2)] }))).toEqual({ do: "wait", until: ago(-3) });
    expect(firstStep(boleta({ past: [past("send", null, 5)] }))).toEqual({ do: "send" });
    const refused = boleta({ status: "pending", past: [past("send", "not_reported", 1)] });
    expect(firstStep(refused)).toEqual({ do: "send" });
  });
});

describe("after a send", () => {
  const first = (more: Partial<Situation> = {}) => factura({ status: "pending", past: [], ...more });
  it.each([
    ["accepted", accepted({ hash: "ours" }), { status: "accepted", next: "stop" }],
    ["accepted without data", accepted(), { status: "accepted", next: "stop" }],
    ["accepted with the hash of another file", accepted({ hash: "other" }), { status: "conflict", next: "stop" }],
    ["rejected", rejected, { status: "rejected", next: "stop" }],
    [
      "rejected for the certificate",
      { ...rejected, accountProblem: true as const },
      { status: "rejected", next: "stop", pause: true },
    ],
    ["processing", { kind: "processing" as const }, { status: "processing", next: "later" }],
    ["SUNAT down", notReported(true), { status: "pending", next: "later" }],
    ["wrong data", notReported(false), { status: "needs_fix", next: "stop" }],
    ["account blocked", blocked, { status: "pending", next: "stop", pause: true }],
    ["no answer", unknown, { status: "unknown", next: "later" }],
    ["already registered", registered(), { status: "unknown", next: "lookup" }],
  ])("%s", (_name, outcome, decision) => {
    expect(afterSend(outcome, first())).toEqual(decision);
  });

  it("an error of the resend says nothing about the first send", () => {
    for (const outcome of [notReported(true), blocked]) {
      expect(afterSend(outcome, boleta()).status).toBe("unknown");
      const ruledOut = factura({ past: [past("send", "unknown", 10), past("lookup", "not_found", 1)] });
      expect(afterSend(outcome, ruledOut).status).toBe("pending");
      const tooEarly = factura({ past: [past("send", "unknown", 10), past("lookup", "not_found", 6)] });
      expect(afterSend(outcome, tooEarly).status).toBe("unknown");
    }
  });

  it("refused for the certificate, the first send may still be accepted", () => {
    const outcome = { ...rejected, accountProblem: true as const };
    expect(afterSend(outcome, boleta())).toEqual({ status: "unknown", next: "stop", pause: true });
    // One whose answer came too late, too.
    const late = boleta({ past: [past("send", "accepted")] });
    expect(afterSend(registered(), late).status).toBe("accepted");
  });

  it("a boleta already registered is ours only if an earlier send may have arrived", () => {
    expect(afterSend(registered(), boleta())).toEqual({ status: "accepted", next: "stop" });
    expect(afterSend(registered(), boleta({ past: [past("send", null)] })).status).toBe("accepted");
    expect(afterSend(registered(true), boleta()).status).toBe("conflict");
    expect(afterSend(registered(), boleta({ past: [] })).status).toBe("conflict");
    expect(afterSend(registered(), boleta({ past: [past("send", "not_reported")] })).status).toBe("conflict");
  });
});

describe("after a lookup", () => {
  it("accepted: ours by its hash, by its total and date, or because we had sent it", () => {
    const status = (data: Partial<Registered>, situation: Partial<Situation> = {}) =>
      afterLookup(accepted(data), factura(situation)).status;
    const neverArrived = { past: [past("send", "already_registered")] };
    expect(status({ hash: "ours" }, neverArrived)).toBe("accepted");
    expect(status({ hash: "other" })).toBe("conflict");
    expect(status({ total: "118", issueDate: "2026-12-30" }, neverArrived)).toBe("accepted");
    expect(status({ total: "118.01", issueDate: "2026-12-30" })).toBe("conflict");
    expect(status({ issueDate: "2026-12-29" })).toBe("conflict");
    expect(status({})).toBe("accepted");
    expect(status({}, neverArrived)).toBe("conflict");
    expect(status({ customerId: "20999999027" })).toBe("accepted");
    expect(status({ customerId: "20000000002" })).toBe("conflict");
    expect(status({ customerId: "20000000002" }, { customerId: null })).toBe("conflict");
  });

  it("not found: sends it again only once the last send had time to arrive", () => {
    const after = (minutes: number) =>
      afterLookup({ kind: "not_found" }, factura({ past: [past("send", "unknown", minutes)] }));
    expect(after(4)).toEqual({ status: "unknown", next: "later" });
    expect(after(5)).toEqual({ status: "unknown", next: "send" });
  });

  it("a pending one is sent unless SUNAT has it", () => {
    const pending = factura({ status: "pending", past: [past("send", "not_reported", 1)] });
    for (const outcome of [unknown, { kind: "not_found" as const }, notReported(false)]) {
      expect(afterLookup(outcome, pending)).toEqual({ status: "pending", next: "send" });
    }
    expect(afterLookup({ kind: "processing" }, pending).next).toBe("later");
    // Only the lookups are refused: the send says if it is the whole account.
    expect(afterLookup(blocked, pending)).toEqual({ status: "pending", next: "send" });
    // Somebody else's: we never sent one that could arrive.
    expect(afterLookup(rejected, pending).status).toBe("conflict");
    expect(afterLookup({ kind: "voided" }, pending).status).toBe("conflict");
  });

  it("one that may have arrived is never sent while SUNAT cannot say", () => {
    expect(afterLookup(unknown, factura())).toEqual({ status: "unknown", next: "later" });
    expect(afterLookup(blocked, factura())).toEqual({ status: "unknown", next: "later" });
    expect(afterLookup(rejected, factura()).status).toBe("rejected");
    expect(afterLookup({ kind: "voided" }, factura()).status).toBe("conflict");
  });

  it("SUNAT said it has one and then does not show it", () => {
    const situation = (first: PastAttempt["outcome"], invalid = false) =>
      factura({ past: [past("send", first), past("send", "already_registered", 0, { invalid })] });
    expect(afterLookup({ kind: "not_found" }, situation("unknown")).status).toBe("accepted");
    expect(afterLookup({ kind: "not_found" }, situation("unknown", true)).status).toBe("conflict");
    expect(afterLookup({ kind: "not_found" }, situation("not_reported")).status).toBe("conflict");
    expect(afterLookup(unknown, situation("not_reported"))).toEqual({ status: "unknown", next: "later" });
  });
});

it("signs a new file after a correction or with a new certificate", () => {
  const pending = (...attempts: PastAttempt[]) => factura({ status: "pending", past: attempts });
  expect(needsNewFile(pending(), true)).toBe(true);
  expect(needsNewFile(pending(past("send", "not_reported", 1, { retryable: true })), true)).toBe(false);
  expect(needsNewFile(pending(past("send", "not_reported", 1, { retryable: true })), false)).toBe(true);
  expect(needsNewFile(pending(past("send", "not_reported", 1, { retryable: false })), true)).toBe(true);
  // It is asked for first. Where it cannot be, two files with one number are never two documents.
  expect(needsNewFile(factura(), false)).toBe(false);
  expect(needsNewFile(factura({ past: [past("send", "unknown"), past("lookup", "not_found", 1)] }), false)).toBe(true);
  expect(needsNewFile(boleta(), false)).toBe(true);
  expect(needsNewFile(boleta(), true)).toBe(false);
});

it("the file SUNAT has is that of the send it did not refuse", () => {
  const winner = (...outcomes: PastAttempt["outcome"][]) =>
    winningSend(outcomes.map((outcome) => past("send", outcome)));
  expect(winner("unknown", "already_registered")).toBe(0);
  expect(winner("unknown", "not_reported", "accepted")).toBe(2);
  expect(winner("not_reported", "account_blocked")).toBe(1);
  expect(winner()).toBe(-1);
  // Refused for the certificate it was signed with: SUNAT has the first one.
  const refused = past("send", "rejected", 5, { accountProblem: true });
  expect(winningSend([past("send", "unknown"), refused, past("send", "already_registered")])).toBe(0);
  expect(winningSend([refused])).toBe(0);
});

it("the CDR of a document is the one that settled it", () => {
  const calls = [past("send", "rejected"), past("send", "already_registered"), past("lookup", "accepted")];
  expect(decidingAnswer("accepted", calls)).toBe(2);
  expect(decidingAnswer("rejected", calls)).toBe(0);
  expect(decidingAnswer("cancelled", calls)).toBe(0);
  // What SUNAT accepted is another document with its number.
  expect(decidingAnswer("conflict", calls)).toBe(-1);
  expect(decidingAnswer("accepted", calls.slice(0, 2))).toBe(-1);
  expect(decidingAnswer("pending", calls)).toBe(-1);
});

it("waits longer each time, and sleeps at night in Lima", () => {
  const minutes = (tries: number) => (nextTry(NOW, tries).getTime() - NOW.getTime()) / 60_000;
  expect([0, 1, 2, 3, 4, 50].map(minutes)).toEqual([1, 5, 15, 60, 60, 60]);
  // 21:30 in Lima, and 2:00 of the same day.
  expect(nextTry(new Date("2026-12-31T02:30:00Z"), 4).toISOString()).toBe("2026-12-31T12:00:00.000Z");
  expect(nextTry(new Date("2026-12-31T07:00:00Z"), 4).toISOString()).toBe("2026-12-31T12:00:00.000Z");
  expect(nextTry(new Date("2026-12-31T02:30:00Z"), 0).toISOString()).toBe("2026-12-31T02:31:00.000Z");
});
