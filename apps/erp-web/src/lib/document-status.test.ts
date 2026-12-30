import { SALES_DOCUMENT_STATUSES } from "@ticketya/erp-api/schemas/sales-documents";
import { expect, test } from "vitest";
import { isInvalid, paymentStatus, statusTone } from "./document-status";

test("what went wrong stands out, and each payment has its state", () => {
  const tones = Object.fromEntries(SALES_DOCUMENT_STATUSES.map((status) => [status, statusTone(status)]));
  expect(tones).toMatchObject({
    accepted: "good",
    pending: "waiting",
    rejected: "bad",
    conflict: "bad",
    voided: "over",
  });
  const payment = {
    condition: "credit",
    paid: "0.00",
    credited: "0.00",
    balance: "10.00",
    dueDate: "2027-01-01",
    nextDueDate: null,
  } as const;
  expect(paymentStatus({ payment })).toBe("Por cobrar");
  expect(paymentStatus({ payment: { ...payment, paid: "5.00", balance: "5.00" } })).toBe("Pagado en parte");
  expect(paymentStatus({ payment: { ...payment, paid: "10.00", balance: "0.00" } })).toBe("Pagado");
  expect(paymentStatus({ payment: { ...payment, credited: "10.00", balance: "0.00" } })).toBe("Sin deuda");
  expect(isInvalid("rejected")).toBe(true);
});
