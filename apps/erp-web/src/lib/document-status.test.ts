import { SALES_DOCUMENT_STATUSES } from "@ticketya/erp-api/schemas/sales-documents";
import { expect, test } from "vitest";
import { isInvalid, paymentStatus, statusTone } from "./document-status";

test("what went wrong stands out, and only what counts is owed", () => {
  const tones = Object.fromEntries(SALES_DOCUMENT_STATUSES.map((status) => [status, statusTone(status)]));
  expect(tones).toMatchObject({
    accepted: "good",
    pending: "waiting",
    rejected: "bad",
    conflict: "bad",
    voided: "over",
  });
  const payment = { condition: "credit", paid: "0.00", balance: "10.00", dueDate: "2027-01-01" } as const;
  expect(paymentStatus({ payment, status: "pending" })).toBe("Por cobrar");
  expect(paymentStatus({ payment: { ...payment, paid: "5.00", balance: "5.00" }, status: "accepted" })).toBe(
    "Pagado en parte",
  );
  expect(paymentStatus({ payment: { ...payment, paid: "10.00", balance: "0.00" }, status: "accepted" })).toBe("Pagado");
  expect(isInvalid("rejected")).toBe(true);
  expect(paymentStatus({ payment, status: "rejected" })).toBe("—");
});
