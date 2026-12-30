import type { Session } from "@ticketya/erp-api/session";
import { describe, expect, it } from "vitest";
import { canSolve, describeStatus, toNumberFilter, toneOf } from "./register-sales";

const sale = { status: "to_invoice", requestedDocument: null, documentProblem: null, document: null } as const;
const document = { id: "d", type: "boleta", series: "B001", number: 1 } as const;
const problem = { code: "customer", message: "El RUC del cliente no es válido." } as const;

describe("register sales", () => {
  it("says what is left to do with a sale", () => {
    const states = [
      sale,
      { ...sale, requestedDocument: "boleta" } as const,
      { ...sale, requestedDocument: "factura", documentProblem: problem } as const,
      { ...sale, status: "invoiced", requestedDocument: "boleta" } as const,
      { ...sale, status: "invoiced", document: { ...document, status: "accepted" } } as const,
      { ...sale, status: "invoiced", document: { ...document, status: "rejected" } } as const,
      { ...sale, status: "void_pending", document: { ...document, status: "accepted" } } as const,
      { ...sale, status: "void_pending", documentProblem: problem } as const,
      // Its problem stays when it is voided, and is nobody's any more.
      { ...sale, status: "voided", requestedDocument: "factura", documentProblem: problem } as const,
    ];
    expect(states.map((state) => [describeStatus(state), toneOf(state)])).toEqual([
      ["Sin comprobante", "over"],
      ["Por emitir", "waiting"],
      ["No se pudo emitir", "bad"],
      ["Con comprobante", "good"],
      ["Con comprobante", "good"],
      ["Comprobante sin valor", "bad"],
      ["Anulación pendiente", "waiting"],
      ["Anulación por resolver", "bad"],
      ["Anulada", "over"],
    ]);
  });

  it("reads a sale note however it is typed", () => {
    expect([" nv01-12 ", "nv01 - 12", "NV01"].map(toNumberFilter)).toEqual(["NV01-12", "NV01-12", "NV01"]);
    expect(["Juan Pérez", "NV01-", "%"].map(toNumberFilter)).toEqual([null, null, null]);
  });

  it("only offers to solve it to who the API lets", () => {
    const session = (roles: Session["roles"], branches: Session["branches"] = "all") =>
      ({ tenantId: "t", user: { id: "u", name: "U" }, roles, branches }) as Session;
    const [own, other, none] = [{ branchId: "a" }, { branchId: "b" }, { branchId: null }];
    expect([own, other, none].map((row) => canSolve(row, session(["sales"], ["a"])))).toEqual([true, false, false]);
    expect(canSolve(none, session(["owner"]))).toBe(true);
    expect(canSolve(own, session(["accountant"]))).toBe(false);
  });
});
