import { describe, expect, it } from "vitest";
import { asksGoods, asksPortal, type ClosingTyped, checkClosing, closingsOf } from "./close-document";

type Closable = Parameters<typeof closingsOf>[0];
const document = (values: Partial<Closable>): Closable => ({
  type: "factura",
  status: "rejected",
  reason: "stopped",
  lastDay: "2026-12-30",
  fromRegister: false,
  ...values,
});
const typed = (values: Partial<ClosingTyped> = {}): ClosingTyped => ({
  as: "superseded",
  reason: "La dirección estaba mal escrita",
  checkedInSunat: false,
  goods: "never_left",
  back: null,
  ...values,
});
const IN_TIME = new Date("2026-12-31T04:59:00Z");
const LATE = new Date("2026-12-31T05:00:00Z");

describe("closingsOf", () => {
  const of = (values: Partial<Closable>, now = IN_TIME) => closingsOf(document(values), now);
  it("offers what fits what SUNAT said", () => {
    expect(of({})).toEqual(["superseded", "cancelled"]);
    expect(of({ status: "conflict" }, LATE)).toEqual(["accepted", "superseded"]);
    expect(of({ status: "needs_fix" })).toEqual(["superseded", "cancelled"]);
    expect(of({ status: "needs_fix" }, LATE)).toEqual(["superseded", "cancelled", "expired"]);
  });
  it("nothing for one that SUNAT may still accept, until its last day in Lima is over", () => {
    for (const status of ["pending", "sending", "processing", "unknown"] as const) {
      expect(of({ status, reason: "due_soon" })).toEqual([]);
      expect(of({ status, reason: "due_soon" }, LATE)).toEqual(["expired", "cancelled"]);
    }
  });
  it("that of a register sale can only be confirmed", () => {
    expect(of({ fromRegister: true })).toEqual([]);
    expect(of({ fromRegister: true, status: "conflict" })).toEqual(["accepted"]);
  });
});

describe("checkClosing", () => {
  it("asks for everything that is missing, and sends nothing meanwhile", () => {
    const { errors, request } = checkClosing(typed({ as: "", reason: " corto ", goods: "" }), document({}));
    expect(Object.keys(errors)).toEqual(["as", "reason"]);
    expect(request).toBeNull();
    expect(checkClosing(typed({ goods: "" }), document({})).errors.goods).toBeDefined();
    expect(checkClosing(typed(), document({ status: "conflict" })).errors.checkedInSunat).toBeDefined();
  });
  it("sends only what was asked", () => {
    const stale = typed({ checkedInSunat: true, back: { day: "2026-12-29", time: "10:00" } });
    expect(checkClosing(stale, document({})).request).toEqual({
      as: "superseded",
      reason: "La dirección estaba mal escrita",
      checkedInSunat: false,
      goods: "never_left",
    });
    const accepted = checkClosing({ ...stale, as: "accepted" }, document({ status: "conflict" })).request;
    expect(accepted).toMatchObject({ as: "accepted", checkedInSunat: true });
    expect(accepted).not.toHaveProperty("goods");
    expect(checkClosing(typed(), document({ type: "factura_credit_note" })).request).not.toHaveProperty("goods");
  });
  it("when the goods came back, in Lima time, and only if the sale is over", () => {
    const back = { day: "2026-12-29", time: "20:30" };
    const cancelled = typed({ as: "cancelled", goods: "returned", back });
    expect(checkClosing(cancelled, document({})).request?.returnedAt).toBe("2026-12-30T01:30:00.000Z");
    expect(checkClosing({ ...cancelled, back: { day: "29", time: "" } }, document({})).errors.back).toBeDefined();
    expect(checkClosing({ ...cancelled, back: null }, document({})).request).not.toHaveProperty("returnedAt");
    expect(checkClosing({ ...cancelled, as: "superseded" }, document({})).request).not.toHaveProperty("returnedAt");
  });
});

it("asks for the portal and the goods only where they matter", () => {
  expect(asksPortal(document({}))).toBe(false);
  expect(asksPortal(document({ status: "needs_fix" }))).toBe(true);
  expect(asksGoods("accepted", document({}))).toBe(false);
  expect(asksGoods("cancelled", document({ type: "boleta_credit_note" }))).toBe(false);
});
