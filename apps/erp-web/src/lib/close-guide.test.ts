import { describe, expect, it } from "vitest";
import {
  type ClosableGuide,
  checkGuideClosing,
  closingsOfGuide,
  type GuideClosingTyped,
  goodsOfGuide,
  isInvoiced,
} from "./close-guide";

const guide = (values: Partial<ClosableGuide> = {}): ClosableGuide => ({
  status: "rejected",
  lastDay: "2026-12-30",
  movesStock: true,
  ...values,
});
const typed = (values: Partial<GuideClosingTyped> = {}): GuideClosingTyped => ({
  as: "superseded",
  reason: "La dirección estaba mal escrita",
  checkedInSunat: false,
  goods: "never_left",
  back: null,
  ...values,
});
const IN_TIME = new Date("2026-12-31T04:59:00Z");
const LATE = new Date("2026-12-31T05:00:00Z");

describe("closingsOfGuide", () => {
  const of = (status: ClosableGuide["status"], now = IN_TIME) => closingsOfGuide(guide({ status }), now);
  it("offers what fits what SUNAT said", () => {
    expect(of("accepted")).toEqual(["voided"]);
    expect(of("conflict")).toEqual(["accepted", "superseded"]);
    for (const status of ["rejected", "expired", "needs_fix", "pending"] as const) {
      expect(of(status)).toEqual(["superseded", "cancelled"]);
    }
    for (const status of ["voided", "cancelled", "superseded"] as const) expect(of(status)).toEqual([]);
  });
  it("nothing for one that SUNAT may still accept, until its last day in Lima is over", () => {
    for (const status of ["sending", "processing", "unknown"] as const) {
      expect(of(status)).toEqual([]);
      expect(of(status, LATE)).toEqual(["superseded", "cancelled"]);
    }
  });
});

describe("checkGuideClosing", () => {
  const errorsOf = (...args: Parameters<typeof checkGuideClosing>) => Object.keys(checkGuideClosing(...args).errors);
  it("asks for what is missing, and sends nothing meanwhile", () => {
    const empty = typed({ as: "", reason: " corto ", goods: "" });
    expect(errorsOf(empty, guide())).toEqual(["as", "reason"]);
    expect(checkGuideClosing(empty, guide()).request).toBeNull();
    expect(errorsOf(typed({ goods: "" }), guide())).toEqual(["goods"]);
    expect(errorsOf(typed({ goods: "returned", back: { day: "2026-12-29", time: "" } }), guide())).toEqual(["back"]);
  });
  it("asks for the portal only where SUNAT may have it", () => {
    for (const status of ["accepted", "conflict", "unknown"] as const) {
      expect(errorsOf(typed(), guide({ status }))).toEqual(["checkedInSunat"]);
    }
    expect(errorsOf(typed(), guide({ status: "needs_fix" }))).toEqual([]);
    expect(checkGuideClosing(typed({ checkedInSunat: true }), guide()).request?.checkedInSunat).toBe(false);
  });
  it("sends only what was asked", () => {
    const back = { day: "2026-12-29", time: "20:30" };
    expect(checkGuideClosing(typed({ as: "cancelled", goods: "returned", back }), guide()).request).toEqual({
      as: "cancelled",
      reason: "La dirección estaba mal escrita",
      checkedInSunat: false,
      goods: "returned",
      returnedAt: "2026-12-30T01:30:00.000Z",
    });
    expect(checkGuideClosing(typed({ goods: "outside", back }), guide()).request).toMatchObject({
      goods: "returned",
      returnedAt: "2026-12-30T01:30:00.000Z",
    });
    expect(checkGuideClosing(typed({ back }), guide()).request).not.toHaveProperty("returnedAt");
    expect(checkGuideClosing(typed(), guide({ movesStock: false })).request).not.toHaveProperty("goods");
    const ours = checkGuideClosing(typed({ as: "accepted", checkedInSunat: true }), guide({ status: "conflict" }));
    expect(ours.request).not.toHaveProperty("goods");
  });
  it("goods still outside only travel with another guide", () => {
    expect(goodsOfGuide("superseded")).toContain("outside");
    expect(goodsOfGuide("cancelled")).not.toContain("outside");
  });
  it("knows when a factura or boleta invoices it", () => {
    expect(isInvoiced([{ quantity: "5.0000", toInvoice: "5" }])).toBe(false);
    expect(isInvoiced([{ quantity: "5.0000", toInvoice: "3.0000" }])).toBe(true);
    expect(isInvoiced([{ quantity: "5.0000", toInvoice: null }])).toBe(false);
  });
});
