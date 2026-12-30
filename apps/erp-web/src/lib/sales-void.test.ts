import type { SalesDocument } from "@ticketya/erp-api/schemas/sales-documents";
import { describe, expect, it } from "vitest";
import {
  describeEffects,
  describeVoid,
  describeVoidAttempt,
  hasOpenVoid,
  lastDayToVoid,
  whyNotVoid,
} from "./sales-void";

const payment = { paid: "0.00", credited: "0.00", balance: "118.00", toReturn: "0.00" };
const sale = (more: object = {}) =>
  ({
    issueDate: "2026-12-20",
    currency: "PEN",
    guides: [],
    payment,
    ...more,
  }) as unknown as SalesDocument;

describe("whyNotVoid", () => {
  it("lets it until the last day, unless the customer has it or it was credited", () => {
    const why = (today: string, more: Partial<Parameters<typeof whyNotVoid>[1]> = {}) =>
      whyNotVoid(sale(), { delivered: false, notes: [], ...more }, today);
    expect(why("2026-12-27")).toBeNull();
    expect(lastDayToVoid("2026-12-27")).toBe("03/01/2027");
    expect(why("2026-12-28")).toBe("Ya pasaron 7 días");
    expect(why("2026-12-20", { delivered: true })).toBe("Ya se imprimió para el cliente");
    expect(why("2026-12-20", { notes: [{ status: "pending" }] })).toBe("Tiene una nota de crédito");
    expect(why("2026-12-20", { notes: [{ status: "rejected" }] })).toBeNull();
  });
});

it("a void that SUNAT refused, or that was late, leaves the document free", () => {
  const open = (status: string) => hasOpenVoid({ void: { status } } as SalesDocument);
  expect(["pending", "sending", "processing", "unknown", "needs_fix", "done"].every(open)).toBe(true);
  expect(["refused", "late"].some(open)).toBe(false);
  expect(hasOpenVoid({ void: null })).toBe(false);
});

it("says what will change, and only that", () => {
  // A currency is written with a space that does not break.
  const effects = (more: object, movedStock = true) =>
    describeEffects(sale(more), movedStock).map((text) => text.replace(/\s/g, " "));
  expect(effects({})).toEqual(["Los productos vuelven al stock.", "El cliente deja de deberte S/ 118.00."]);
  expect(effects({ guides: [{}] })[0]).toContain("menos los que salieron con una guía");
  const partly = { payment: { ...payment, paid: "18.00", balance: "100.00" } };
  // Of a register: its goods left with the sale.
  expect(effects(partly, false)).toEqual([
    "El stock no cambia: este comprobante no lo movió.",
    "El cliente deja de deberte S/ 100.00.",
    "Queda por devolverle al cliente S/ 18.00.",
  ]);
});

it("tells how it goes without promising what is not being done", () => {
  expect(describeVoid("processing", "on").help).toContain("sigue valiendo");
  expect(describeVoid("pending", "paused").help).toContain("cuando se reanude");
  expect(describeVoid("processing", "paused").help).not.toContain("enviaremos");
  expect(describeVoid("done", "on").help).not.toContain("sigue valiendo");
  expect(describeVoid("refused", undefined).help).toContain("nota de crédito");
  expect(describeVoidAttempt({ kind: "lookup", outcome: "voided" }).result).toBe("SUNAT lo anuló");
  expect(describeVoidAttempt({ kind: "send", outcome: null }).result).toBe("Sin respuesta todavía");
  expect(describeVoidAttempt({ kind: "send", outcome: "new_one" }).result).toBe("new_one");
});
