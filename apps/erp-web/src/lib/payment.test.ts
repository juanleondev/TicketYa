import { expect, test } from "vitest";
import {
  checkPayment,
  EMPTY_PAYMENT,
  newPayment,
  type PaymentDraft,
  remaining,
  spread,
  withoutAmounts,
} from "./payment";

const today = "2026-12-30";
const customer = { name: "Ana", paymentTermDays: 30, creditLimit: "1000.00" };
const check = (payment: Partial<PaymentDraft>, more: Partial<Parameters<typeof checkPayment>[1]> = {}) =>
  checkPayment({ ...EMPTY_PAYMENT, ...payment }, { total: "100.00", currency: "PEN", customer, today, ...more });

test("one payment needs no amount; several add up to the total", () => {
  expect(check({}, { customer: null }).request).toEqual({ condition: "cash", payments: [{ method: "cash" }] });
  const transfer = { ...newPayment("40", "transfer"), reference: " 123 " };
  expect(check({ payments: [newPayment("60.00"), transfer] }).request).toEqual({
    condition: "cash",
    payments: [
      { method: "cash", amount: "60.00" },
      { method: "transfer", amount: "40.00", reference: "123" },
    ],
  });
  // Typed before going back to cash, where the field is not shown.
  const hidden = { ...newPayment(), reference: "123" };
  expect(check({ payments: [hidden] }).request).toEqual({ condition: "cash", payments: [{ method: "cash" }] });
  const less = check({ payments: [newPayment("60.00"), newPayment("39.99")] });
  expect(less.request).toBeNull();
  expect(less.error?.replaceAll("\u00a0", " ")).toBe("Los pagos suman S/ 99.99 y el total es S/ 100.00.");
  const empty = newPayment();
  expect(check({ payments: [newPayment("100"), empty] }).rows[empty.key]?.amount).toBeDefined();
  expect(remaining("100.00", [newPayment("60.5"), newPayment("x")], "PEN")).toBe("39.50");
  expect(remaining("100.00", [newPayment("200")], "PEN")).toBe("");
});

test("credit only for who has it, and within their days", () => {
  const credit = { condition: "credit" } as const;
  expect(check(credit).request).toEqual({ condition: "credit" });
  expect(check(credit).summary).toBe("Al crédito, vence el 29/01/2027");
  expect(check({ ...credit, days: "15" }).request).toEqual({ condition: "credit", days: 15 });
  for (const days of ["0", "31", "x", "1.5"]) expect(check({ ...credit, days }).days).toBe("De 1 a 30 días.");
  expect(check(credit, { customer: null }).error).toContain("necesita un cliente");
  expect(check(credit, { customer: { ...customer, paymentTermDays: 0 } }).error).toContain("no tiene crédito");
  expect(check(credit, { customer: { ...customer, creditLimit: "0.00" } }).request).toBeNull();
});

test("instalments add up exactly, in order and within the days", () => {
  const instalments = spread("100.00", 3, today, 30);
  expect(instalments.map(({ amount, dueDate }) => [amount, dueDate])).toEqual([
    ["33.33", "2027-01-09"],
    ["33.33", "2027-01-19"],
    ["33.34", "2027-01-29"],
  ]);
  const credit = { condition: "credit", instalments } as const;
  expect(check(credit).request).toMatchObject({ condition: "credit", instalments: [{ amount: "33.33" }, {}, {}] });
  expect(check(credit, { total: "100.01" }).error).toContain("suman");
  const [first, second, third] = instalments as [
    (typeof instalments)[0],
    (typeof instalments)[0],
    (typeof instalments)[0],
  ];
  const wrong = check({
    condition: "credit",
    instalments: [
      { ...first, dueDate: today },
      { ...second, dueDate: "" },
      { ...third, dueDate: "2027-01-30" },
    ],
  });
  expect([first, second, third].map(({ key }) => wrong.rows[key]?.dueDate)).toEqual([
    "Debe ser después de hoy.",
    "Escribe la fecha.",
    "Como máximo el 29/01/2027.",
  ]);
  // More instalments than days would not fit, but never two on the same day.
  expect(new Set(spread("10.00", 7, today, 7).map(({ dueDate }) => dueDate)).size).toBe(7);
});

test("the amounts do not survive a change of currency", () => {
  const changed = withoutAmounts({ ...EMPTY_PAYMENT, payments: [newPayment("60"), newPayment("40")] });
  expect(changed.payments.map(({ amount }) => amount)).toEqual(["", ""]);
});
