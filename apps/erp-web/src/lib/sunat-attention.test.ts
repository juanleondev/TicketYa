import { describe, expect, it } from "vitest";
import { canRetry, describeCounts, describeDeadline, describeSituation } from "./sunat-attention";

describe("describeCounts", () => {
  it("leaves out what has none, and joins the rest", () => {
    expect(describeCounts({ due_soon: 0, late: 0, stopped: 1, delayed: 0 })).toBe("1 necesita que lo revises");
    expect(describeCounts({ due_soon: 2, late: 1, stopped: 0, delayed: 3 })).toBe(
      "2 están por vencer, 1 pasó su plazo y 3 están demorados",
    );
  });
});

describe("describeDeadline", () => {
  const at = (now: string) => describeDeadline({ status: "pending", lastDay: "2026-12-30" }, new Date(now));
  it("counts Lima days", () => {
    // 23:30 of the 28th in Lima is already the 29th in UTC.
    expect(at("2026-12-29T04:30:00Z")).toBe("Vence el 30/12/2026");
    expect(at("2026-12-29T05:00:00Z")).toBe("Vence mañana");
    expect(at("2026-12-31T04:59:00Z")).toBe("Vence hoy");
    expect(at("2026-12-31T05:00:00Z")).toBe("Venció el 30/12/2026");
  });
  it("a rejected one has none", () => {
    expect(describeDeadline({ status: "rejected", lastDay: "2026-12-30" })).toBeNull();
  });
});

describe("what to do", () => {
  it("never offers to send what must not be sent again", () => {
    for (const status of ["rejected", "conflict", "expired"] as const) {
      expect(canRetry({ status, reason: "stopped" }, false)).toBe(false);
    }
    expect(canRetry({ status: "pending", reason: "late" }, false)).toBe(false);
    expect(canRetry({ status: "pending", reason: "due_soon" }, true)).toBe(false);
    expect(canRetry({ status: "needs_fix", reason: "stopped" }, false)).toBe(true);
    expect(canRetry({ status: "pending", reason: "due_soon" }, false)).toBe(true);
  });
  it("what passed its deadline is not said to be still trying", () => {
    expect(describeSituation({ status: "pending", reason: "late" }, false).title).toBe(
      "Pasó el plazo y SUNAT no lo aceptó",
    );
  });
});
