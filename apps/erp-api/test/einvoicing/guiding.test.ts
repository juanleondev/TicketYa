import { describe, expect, it } from "vitest";
import {
  afterGuide,
  firstGuideStep,
  type GuideOutcome,
  type GuideSituation,
  guideMayBeThere,
  guideTicketOf,
  lastGuideDay,
  needsNewGuideFile,
  withTickets,
} from "../../src/einvoicing/guiding";
import type { PastAttempt } from "../../src/einvoicing/sending";

const NOW = new Date("2027-01-05T15:00:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const sent = (outcome: PastAttempt["outcome"], minutes = 10, more = {}): PastAttempt => ({
  kind: "send",
  outcome,
  at: ago(minutes),
  ...more,
});
const asked = (outcome: PastAttempt["outcome"], more = {}): PastAttempt => ({
  kind: "lookup",
  outcome,
  at: ago(1),
  ...more,
});
const received = (minutes = 10) => sent("processing", minutes, { ticket: "7" });
const at = (past: PastAttempt[], more: Partial<GuideSituation> = {}): GuideSituation => ({
  status: "unknown",
  past,
  hashes: ["ours"],
  now: NOW,
  ...more,
});
const issues = { issues: [] };
const registered = (invalid = false) => ({ kind: "already_registered", invalid, ...issues }) as const;
const notReported = (retryable: boolean) => ({ kind: "not_reported", retryable, ...issues }) as const;
const accepted = (hash: string) =>
  ({
    kind: "accepted",
    registered: { hash, total: null, issueDate: null, customerId: null },
    observations: [],
    receipt: null,
  }) as unknown as GuideOutcome;

it("can be sent until the day after its date", () => {
  expect(lastGuideDay("2026-12-31")).toBe("2027-01-01");
});

describe("first step", () => {
  it("sends what SUNAT does not have, and asks with the ticket", () => {
    expect(firstGuideStep(at([], { status: "pending" }))).toEqual({ do: "send" });
    expect(firstGuideStep(at([received()], { status: "processing" }))).toEqual({ do: "lookup" });
  });
  it("without a ticket, waits before sending the same file again", () => {
    expect(firstGuideStep(at([sent("unknown", 2)]))).toEqual({ do: "wait", until: ago(-3) });
    expect(firstGuideStep(at([sent(null)]))).toEqual({ do: "send" });
    expect(needsNewGuideFile(at([sent(null)]), true)).toBe(false);
  });
  it("a ticket that SUNAT does not know is not asked for again", () => {
    const past = [received(), asked("not_found")];
    expect(guideTicketOf(past)).toBeUndefined();
    expect(firstGuideStep(at(past))).toEqual({ do: "send" });
    expect(guideMayBeThere(past)).toBe(true);
  });
  it("but one asked for in the same second may still be known later", () => {
    const early = { ...asked("not_found"), at: ago(10) };
    expect(firstGuideStep(at([received(), early]))).toEqual({ do: "lookup" });
  });
  it("a login refused keeps the ticket, unless the ticket itself ended in that", () => {
    const blocked = asked("account_blocked");
    expect(firstGuideStep(at([received(), blocked, blocked]))).toEqual({ do: "lookup" });
    const ended = [received(), asked("account_blocked", { ended: true })];
    expect(firstGuideStep(at(ended, { status: "pending" }))).toEqual({ do: "send" });
    expect(guideMayBeThere(ended)).toBe(false);
  });
  it("a rejection whose answer came too late is asked for again, not sent", () => {
    expect(firstGuideStep(at([received(), asked("rejected")]))).toEqual({ do: "lookup" });
    expect(firstGuideStep(at([received(), asked("rejected", { accountProblem: true })]))).toEqual({ do: "send" });
  });
});

it("a ticket that ended without the guide leaves nothing at SUNAT, and asks for another file", () => {
  const past = [received(), asked("not_reported", { retryable: false })];
  expect(guideMayBeThere(past)).toBe(false);
  expect(needsNewGuideFile(at(past), true)).toBe(true);
  expect(needsNewGuideFile(at([received(), asked("not_reported", { retryable: true })]), true)).toBe(false);
  // The places stay, because each attempt has its file.
  expect(withTickets(past)).toHaveLength(2);
});

describe("after each answer", () => {
  it.each<[string, "send" | "lookup", GuideOutcome, PastAttempt[], object]>([
    [
      "asks for the ticket at once",
      "send",
      { kind: "processing", ticket: "7" },
      [],
      { status: "processing", next: "lookup" },
    ],
    [
      "still in process",
      "lookup",
      { kind: "processing" },
      [received()],
      { status: "processing", next: "later", fresh: true },
    ],
    [
      "still in process, again",
      "lookup",
      { kind: "processing" },
      [received(), asked("processing")],
      { status: "processing", next: "later" },
    ],
    [
      "the ticket ended with the account",
      "lookup",
      { kind: "account_blocked", ended: true, ...issues },
      [received()],
      { status: "pending", next: "stop", pause: true },
    ],
    ["too late to send it", "send", { kind: "late" }, [], { status: "expired", next: "stop" }],
    ["accepted", "lookup", accepted("ours"), [received()], { status: "accepted", next: "stop" }],
    ["accepted, but another file", "lookup", accepted("theirs"), [received()], { status: "conflict", next: "stop" }],
    ["somebody else has the number", "lookup", registered(), [received()], { status: "conflict", next: "stop" }],
    [
      "the first one had arrived",
      "lookup",
      registered(),
      [sent("unknown", 20), received()],
      { status: "accepted", next: "stop" },
    ],
    [
      "and SUNAT had refused it",
      "lookup",
      registered(true),
      [sent("unknown", 20), received()],
      { status: "conflict", next: "stop" },
    ],
    [
      "an unknown ticket, just sent",
      "lookup",
      { kind: "not_found", ...issues },
      [received(1)],
      { status: "unknown", next: "later" },
    ],
    [
      "an unknown ticket",
      "lookup",
      { kind: "not_found", ...issues },
      [received()],
      { status: "unknown", next: "send" },
    ],
    [
      "no answer about the ticket",
      "lookup",
      { kind: "unknown", ...issues },
      [received()],
      { status: "processing", next: "later" },
    ],
    [
      "the login, asking",
      "lookup",
      { kind: "account_blocked", ...issues },
      [received()],
      { status: "processing", next: "stop", pause: true },
    ],
    [
      "the login, sending",
      "send",
      { kind: "account_blocked", ...issues },
      [],
      { status: "pending", next: "stop", pause: true },
    ],
    ["SUNAT is down", "send", notReported(true), [], { status: "pending", next: "later" }],
    [
      "the ticket ended because SUNAT failed",
      "lookup",
      notReported(true),
      [received()],
      { status: "pending", next: "later" },
    ],
    [
      "the ticket ended with wrong data",
      "lookup",
      notReported(false),
      [received()],
      { status: "needs_fix", next: "stop" },
    ],
    ["no answer", "send", { kind: "unknown", ...issues }, [], { status: "unknown", next: "later" }],
  ])("%s", (_, step, outcome, past, decision) => {
    expect(afterGuide(step, outcome, at(past, { status: step === "lookup" ? "processing" : "pending" }))).toEqual(
      decision,
    );
  });
});
