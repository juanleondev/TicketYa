import type { SalesDocument } from "@ticketya/erp-api/schemas/sales-documents";
import { expect, test } from "vitest";
import { fileName, isPrintable, qrText } from "./printed-document";

const sale = {
  type: "factura",
  series: "F001",
  number: 12,
  issueDate: "2026-12-30",
  issuer: { ruc: "20999999991" },
  customer: { docType: "ruc", docNumber: "20999999027" },
  igv: "18.00",
  total: "118.00",
} as SalesDocument;

test("the QR has what SUNAT wants, in its order", () => {
  expect(qrText(sale, "abc=")).toBe("20999999991|01|F001|12|18.00|118.00|2026-12-30|6|20999999027|abc=");
  expect(qrText({ ...sale, type: "boleta", series: "B001", customer: null }, "abc=")).toBe(
    "20999999991|03|B001|12|18.00|118.00|2026-12-30|0|-|abc=",
  );
  expect(qrText({ ...sale, type: "boleta_credit_note", series: "BC01" }, "abc=")).toContain("|07|BC01|");
});

test("the PDF is called like the files of SUNAT", () => {
  expect(fileName(sale)).toBe("20999999991-01-F001-12");
});

test("only what may be given to a customer is printed", () => {
  for (const status of ["accepted", "pending", "sending", "processing", "unknown"] as const)
    expect(isPrintable(status)).toBe(true);
  for (const status of ["rejected", "needs_fix", "conflict", "voided", "expired", "cancelled", "superseded"] as const)
    expect(isPrintable(status)).toBe(false);
  expect(isPrintable("pending", "2026-12-30", "2026-12-30")).toBe(true);
  expect(isPrintable("pending", "2026-12-29", "2026-12-30")).toBe(false);
  expect(isPrintable("accepted", "2026-12-29", "2026-12-30")).toBe(true);
});
