import { describe, expect, it } from "vitest";
import type { PastAttempt } from "../../src/einvoicing/sending";
import {
  afterVoid,
  canVoidOn,
  firstVoidStep,
  mayBeThere,
  needsNewNotice,
  ticketOf,
  type VoidSituation,
} from "../../src/einvoicing/voiding";

const NOW = new Date("2027-01-05T15:00:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const sent = (outcome: PastAttempt["outcome"], minutes = 10, more = {}): PastAttempt => ({
  kind: "send",
  outcome,
  at: ago(minutes),
  ...more,
});
const factura = (more: Partial<VoidSituation> = {}): VoidSituation => ({
  status: "unknown",
  past: [sent("unknown")],
  canLookUp: true,
  now: NOW,
  ...more,
});
const boleta = (more: Partial<VoidSituation> = {}) => factura({ canLookUp: false, ...more });
const pending = factura({ status: "pending", past: [] });
const issues = { issues: [] };
const notReported = (retryable: boolean) => ({ kind: "not_reported", retryable, receipt: null, ...issues }) as const;
const taken = (what: "document" | "notice") => ({ kind: "already_registered", what, ...issues }) as const;

it("counts seven days from the date of the document", () => {
  expect(canVoidOn("2027-01-05", "2026-12-29")).toBe(true);
  expect(canVoidOn("2027-01-06", "2026-12-29")).toBe(false);
});

describe("first step", () => {
  it("sends what SUNAT does not have", () => {
    expect(firstVoidStep(pending)).toEqual({ do: "send" });
    expect(firstVoidStep(boleta({ status: "pending", past: [sent("not_reported", 0)] }))).toEqual({ do: "send" });
  });
  it("asks with the ticket, or for the factura", () => {
    const past = [sent("processing", 1, { ticket: "7" })];
    expect(firstVoidStep(boleta({ status: "processing", past }))).toEqual({ do: "lookup" });
    expect(firstVoidStep(factura())).toEqual({ do: "lookup" });
  });
  it("waits before repeating the notice of a boleta that may have arrived", () => {
    expect(firstVoidStep(boleta({ past: [sent(null, 2)] }))).toEqual({ do: "wait", until: ago(-3) });
    expect(firstVoidStep(boleta())).toEqual({ do: "send" });
  });
});

describe("another notice", () => {
  const after = (attempt: PastAttempt, current = true) =>
    needsNewNotice(factura({ status: "pending", past: [attempt] }), current);
  it("when there is none, or the last one is useless", () => {
    expect(needsNewNotice(pending, true)).toBe(true);
    expect(after(sent("not_reported", 1, { retryable: false }))).toBe(true);
    expect(after(sent("already_registered", 1, { what: "notice" }))).toBe(true);
    expect(after(sent("not_reported", 1, { retryable: true }), false)).toBe(true);
  });
  it("when the account changed, even if the last one may be there: its old signature would be refused again", () => {
    expect(needsNewNotice(factura(), false)).toBe(true);
  });
  it("when its number is taken and nothing else is known", () => {
    expect(
      needsNewNotice(boleta({ past: [sent(null), sent("already_registered", 5, { what: "notice" })] }), true),
    ).toBe(true);
  });
  it("never when the last one may be there, or still works", () => {
    expect(after(sent("not_reported", 1, { retryable: true }))).toBe(false);
    expect(needsNewNotice(factura(), true)).toBe(false);
  });
});

describe("a ticket that says that SUNAT already had it", () => {
  const ticket = sent("processing", 10, { ticket: "7" });
  const answered = (what: "document" | "notice"): PastAttempt => ({
    ...{ kind: "lookup", outcome: "already_registered", at: ago(9), what },
  });
  it("is not asked again: a factura asks for the document, and a boleta sends another notice", () => {
    for (const what of ["document", "notice"] as const) {
      const past = [ticket, answered(what)];
      expect(ticketOf(past)).toBeUndefined();
      expect(firstVoidStep(factura({ past }))).toEqual({ do: "lookup" });
      expect(needsNewNotice(factura({ past }), true)).toBe(true);
    }
    expect(firstVoidStep(boleta({ past: [ticket, answered("notice")] }))).toEqual({ do: "send" });
    const processing = boleta({ status: "processing", past: [ticket] });
    expect(afterVoid("lookup", taken("notice"), processing)).toEqual({ status: "unknown", next: "later" });
    expect(afterVoid("lookup", taken("document"), processing)).toEqual({ status: "done", next: "stop" });
  });
  it("a later notice has its own", () => {
    expect(ticketOf([ticket, answered("notice"), sent("processing", 1, { ticket: "8" })])).toBe("8");
  });
});

it("knows when SUNAT may have voided it, so the days cannot end it", () => {
  expect(mayBeThere([sent("processing")])).toBe(true);
  expect(mayBeThere([sent(null)])).toBe(true);
  expect(mayBeThere([sent("already_registered", 1, { what: "document" })])).toBe(true);
  expect(mayBeThere([sent("not_reported"), sent("already_registered", 1, { what: "notice" })])).toBe(false);
  expect(mayBeThere([sent("processing", 1, { ticket: "7" })])).toBe(false);
});

describe("after each answer", () => {
  it("ends", () => {
    expect(afterVoid("lookup", { kind: "voided", receipt: null }, factura())).toEqual({ status: "done", next: "stop" });
    const refused = { kind: "refused", receipt: null, ...issues } as const;
    expect(afterVoid("lookup", refused, pending)).toEqual({ status: "refused", next: "stop" });
    expect(afterVoid("send", { kind: "late" }, pending)).toEqual({ status: "late", next: "stop" });
  });
  it("a refusal is final once an earlier notice had time to be processed", () => {
    const refused = { kind: "refused", receipt: null, ...issues } as const;
    expect(afterVoid("lookup", refused, boleta())).toEqual({ status: "unknown", next: "later" });
    const again = boleta({ past: [sent("unknown", 20), sent("refused", 10)] });
    expect(needsNewNotice(again, true)).toBe(true);
    expect(afterVoid("send", refused, again)).toEqual({ status: "refused", next: "stop" });
  });
  it("waits for a ticket", () => {
    expect(afterVoid("send", { kind: "processing", ticket: "7" }, pending)).toEqual({
      status: "processing",
      next: "later",
    });
  });
  it("one that did not arrive is tried again, unless its data is wrong", () => {
    expect(afterVoid("send", notReported(true), pending)).toEqual({ status: "pending", next: "later" });
    expect(afterVoid("send", notReported(false), pending)).toEqual({ status: "needs_fix", next: "stop" });
    // An earlier one may be there.
    expect(afterVoid("send", notReported(true), factura()).status).toBe("unknown");
    expect(afterVoid("lookup", notReported(true), factura({ status: "processing" })).status).toBe("processing");
  });
  it("pauses when the account or its certificate is the problem", () => {
    const bad = { ...notReported(false), accountProblem: true } as const;
    expect(afterVoid("lookup", bad, factura({ status: "processing" }))).toEqual({
      status: "pending",
      next: "stop",
      pause: true,
    });
    const blocked = { kind: "account_blocked", ...issues } as const;
    expect(afterVoid("send", blocked, pending)).toEqual({ status: "pending", next: "stop", pause: true });
    // Asking is another service, whose login may fail alone.
    expect(afterVoid("lookup", blocked, factura())).toEqual({ status: "unknown", next: "later" });
  });
  it("a document that is already voided: asks, or believes it for a boleta", () => {
    expect(afterVoid("send", taken("document"), factura())).toEqual({ status: "unknown", next: "lookup" });
    expect(afterVoid("send", taken("document"), boleta())).toEqual({ status: "done", next: "stop" });
  });
  it("a number that is taken: by another notice, or by this one", () => {
    expect(afterVoid("send", taken("notice"), pending)).toEqual({ status: "pending", next: "later" });
    expect(afterVoid("send", taken("notice"), boleta())).toEqual({ status: "unknown", next: "later" });
  });
  it("one that SUNAT does not show is sent again once it had time to arrive", () => {
    expect(afterVoid("lookup", { kind: "not_found" }, factura({ past: [sent("unknown", 1)] })).next).toBe("later");
    expect(afterVoid("lookup", { kind: "not_found" }, factura())).toEqual({ status: "unknown", next: "send" });
    expect(afterVoid("send", { kind: "unknown", ...issues }, pending)).toEqual({ status: "unknown", next: "later" });
  });
});
