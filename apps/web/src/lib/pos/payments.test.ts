import type { PaymentMethod } from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import { checkPayments, type PaymentLine, quickTenderOptions } from "./payments";

const methods: PaymentMethod[] = [
  { id: "cash", name: "Efectivo", kind: "cash", requiresReference: false, active: true, sortOrder: 0 },
  { id: "yape", name: "Yape", kind: "wallet", requiresReference: true, active: true, sortOrder: 1 },
  { id: "card", name: "Tarjeta", kind: "card", requiresReference: false, active: true, sortOrder: 3 },
];

const line = (
  id: string,
  methodId: string,
  amount: string,
  reference = "",
  voucherId = null as string | null,
): PaymentLine => ({
  id,
  methodId,
  amount,
  reference,
  voucherId,
});

describe("checkPayments", () => {
  it("accepts a single exact cash payment and computes the change", () => {
    const check = checkPayments(4550, [line("a", "cash", "45.50")], methods, "50");
    expect(check.ok).toBe(true);
    expect(check.payments).toEqual([{ paymentMethodId: "cash", amount: 4550, reference: null, voucherId: null }]);
    expect(check.tendered).toBe(5000);
    expect(check.change).toBe(450);
  });

  it("splits the total across methods", () => {
    const check = checkPayments(
      10000,
      [line("a", "cash", "30"), line("b", "yape", "50,00", " 123456 "), line("c", "card", "20")],
      methods,
    );
    expect(check.ok).toBe(true);
    expect(check.cashAmount).toBe(3000);
    expect(check.payments[1]).toEqual({ paymentMethodId: "yape", amount: 5000, reference: "123456", voucherId: null });
    expect(check.change).toBeNull();
  });

  it("reports what is missing or in excess", () => {
    const short = checkPayments(10000, [line("a", "card", "60")], methods);
    expect(short.ok).toBe(false);
    expect(short.remaining).toBe(4000);
    expect(short.errors[0]).toMatch(/^Falta cobrar/);

    const over = checkPayments(10000, [line("a", "card", "120")], methods);
    expect(over.remaining).toBe(-2000);
    expect(over.errors[0]).toMatch(/exceden el total/);
  });

  it("sends the voucher photo only for methods that accept one", () => {
    const check = checkPayments(
      3000,
      [line("a", "yape", "20", "123456", "photo-yape"), line("b", "cash", "10", "", "photo-left-on-cash")],
      methods,
    );
    expect(check.ok).toBe(true);
    expect(check.payments.map((payment) => payment.voucherId)).toEqual(["photo-yape", null]);
  });

  it("requires the operation number for methods that need it", () => {
    const check = checkPayments(1000, [line("a", "yape", "10", "  ")], methods);
    expect(check.ok).toBe(false);
    expect(check.lineErrors.a).toBe("Ingresa el número de operación de Yape.");
  });

  it("rejects invalid amounts and unknown methods", () => {
    const check = checkPayments(1000, [line("a", "cash", "abc"), line("b", "gone", "10")], methods);
    expect(check.lineErrors).toEqual({ a: "Ingresa un monto válido.", b: "Elige un método de pago." });
    expect(checkPayments(1000, [line("a", "cash", "0")], methods).lineErrors.a).toBe("Ingresa un monto válido.");
  });

  it("checks that the cash tendered covers the cash part", () => {
    const check = checkPayments(5000, [line("a", "cash", "20"), line("b", "card", "30")], methods, "10");
    expect(check.ok).toBe(false);
    expect(check.errors).toContain(`El efectivo recibido es menor a ${"S/ 20.00"}.`);
    expect(checkPayments(5000, [line("a", "cash", "50")], methods, "x").errors).toContain(
      "El efectivo recibido no es válido.",
    );
  });

  it("ignores the tendered amount without cash payments", () => {
    const check = checkPayments(1000, [line("a", "card", "10")], methods, "50");
    expect(check.ok).toBe(true);
    expect(check.tendered).toBeNull();
  });

  it("needs a payment unless the total is zero", () => {
    expect(checkPayments(1000, [], methods).errors).toEqual(["Agrega al menos un método de pago."]);
    expect(checkPayments(0, [], methods).ok).toBe(true);
  });
});

describe("quickTenderOptions", () => {
  it("offers the exact amount and the next round amounts", () => {
    expect(quickTenderOptions(4550)).toEqual([4550, 5000, 10000, 20000]);
    expect(quickTenderOptions(2000)).toEqual([2000, 5000, 10000, 20000]);
    expect(quickTenderOptions(0)).toEqual([]);
  });
});
