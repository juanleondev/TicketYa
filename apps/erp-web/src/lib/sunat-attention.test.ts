import { describe, expect, it } from "vitest";
import {
  canRetry,
  describeAttempt,
  describeCounts,
  describeDeadline,
  describeIssues,
  describeSituation,
  describeVoid,
} from "./sunat-attention";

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
    for (const status of ["rejected", "conflict", "needs_fix"] as const) {
      expect(canRetry({ status, reason: "stopped" }, "on")).toBe(false);
    }
    expect(canRetry({ status: "pending", reason: "late" }, "on")).toBe(false);
    expect(canRetry({ status: "pending", reason: "due_soon" }, "paused")).toBe(false);
    expect(canRetry({ status: "pending", reason: "due_soon" }, "not_ready")).toBe(false);
    expect(canRetry({ status: "pending", reason: "due_soon" }, "on")).toBe(true);
  });
  it("only one SUNAT rejected is to be issued again: any other may still be accepted", () => {
    for (const status of ["pending", "unknown", "needs_fix", "conflict"] as const) {
      expect(describeSituation({ status, reason: "late" }, "on", true, "here").help).toMatch(/^No emitas otro/);
    }
    expect(describeSituation({ status: "rejected", reason: "stopped" }, "on", true, "here").help).toContain(
      "ya no se puede usar",
    );
  });
  it("says who can close it, and never promises it for the document of a register sale", () => {
    const help = (closing: "here" | "owner" | "not_yet" | "unknown") =>
      describeSituation({ status: "needs_fix", reason: "stopped" }, "on", true, closing).help;
    expect(help("here")).toContain("Ciérralo");
    expect(help("owner")).toContain("El dueño puede cerrarlo");
    expect(help("unknown")).toContain("salvo que sea de una venta de caja");
    expect(help("not_yet")).toContain("todavía no se puede cerrar");
  });
  it("never says that it is being tried when nothing is sent, nor offers what the user cannot do", () => {
    const help = (sending: "on" | "paused" | "not_ready", mayRetry: boolean) =>
      describeSituation({ status: "pending", reason: "delayed" }, sending, mayRetry, "owner").help;
    expect(help("on", true)).toBe("Lo seguimos intentando. También puedes enviarlo ahora.");
    expect(help("on", false)).toBe("Lo seguimos intentando.");
    expect(help("paused", true)).not.toContain("intentando");
    expect(help("not_ready", true)).not.toContain("intentando");
  });
  it("of a void: what is true now, and what this user can do", () => {
    const help = (...[row, sending = "on", isOwner = true]: Partial<Parameters<typeof describeVoid>>) =>
      describeVoid(
        { status: "pending", lastDay: "2026-12-30", ...row },
        sending,
        isOwner,
        new Date("2026-12-31T12:00:00Z"),
      ).help;
    expect(help()).toContain("intentando");
    for (const status of ["pending", "unknown"] as const) {
      expect(help({ status, lastDay: "2026-12-30" }, "paused")).toBe("Seguirá cuando se reanude el envío.");
      expect(help({ status, lastDay: "2026-12-30" }, "not_ready")).toContain("conexión con SUNAT");
    }
    expect(help({ status: "unknown", lastDay: "2026-12-30" })).not.toContain("válido");
    expect(help({ status: "needs_fix", lastDay: "2026-12-30" })).toContain("ya pasó el plazo");
    expect(help({ status: "needs_fix", lastDay: "2026-12-31" })).toContain("corregirlo");
    expect(help({ status: "refused", lastDay: "2026-12-31" })).toContain("emite una nota");
    expect(help({ status: "refused", lastDay: "2026-12-31" }, "on", false)).toContain("pide al dueño");
  });
  it("tells what SUNAT said from what we did", () => {
    expect(describeIssues([{ code: "2017", message: "Dato no válido" }])).toBe(
      "Respuesta de SUNAT: Dato no válido (código 2017)",
    );
    expect(describeIssues([{ code: "NO_ANSWER", message: "SUNAT no respondió" }])).toBe("SUNAT no respondió");
  });
});

describe("describeAttempt", () => {
  it("tells sending from asking, and shows what it does not know as it comes", () => {
    const result = (kind: "send" | "lookup", outcome: string | null) => describeAttempt({ kind, outcome }, "accepted");
    expect(result("send", "accepted")).toEqual({ action: "Envío", result: "SUNAT lo aceptó" });
    expect(result("lookup", "accepted")).toEqual({ action: "Consulta", result: "SUNAT lo tiene aceptado" });
    expect(result("lookup", "unknown").result).toBe("No sabemos si SUNAT lo recibió");
    expect(result("send", null).result).toBe("Sin respuesta todavía");
    expect(result("send", "new_one").result).toBe("new_one");
  });
  it("in a conflict, what SUNAT accepted is not this document", () => {
    const { result } = describeAttempt({ kind: "lookup", outcome: "accepted" }, "conflict");
    expect(result).toBe("SUNAT tiene otro comprobante con este número");
    // Nor once it was replaced, but there a rejection may be its own.
    const replaced = (outcome: string) => describeAttempt({ kind: "lookup", outcome }, "superseded").result;
    expect(replaced("accepted")).toBe("SUNAT tiene otro comprobante con este número");
    expect(replaced("rejected")).toBe("SUNAT lo tiene rechazado");
  });
});
