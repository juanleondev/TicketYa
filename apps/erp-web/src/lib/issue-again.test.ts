import type { Party } from "@ticketya/erp-api/schemas/parties";
import type { Product } from "@ticketya/erp-api/schemas/products";
import type { SalesDocument } from "@ticketya/erp-api/schemas/sales-documents";
import { expect, test } from "vitest";
import { draftFrom } from "./issue-again";
import { checkDraft } from "./sales-document";

const nail = { id: "nail", name: "Clavo", active: true, igvType: "taxed", listPrice: "99.00" } as Product;
const party = {
  id: "p",
  name: "Ana",
  docType: "ruc",
  docNumber: "20999999027",
  isCustomer: true,
  deletedAt: null,
  paymentTermDays: 60,
  creditLimit: "5000.00",
} as Party;
const paid = (more: object = {}) => ({ method: "cash", amount: "25.00", reference: null, collectionId: null, ...more });
const closed = (more: object = {}) =>
  ({
    type: "factura",
    currency: "PEN",
    issueDate: "2026-12-01",
    customer: { id: "p", name: "Ana" },
    lines: [
      { productId: "nail", description: "Clavo", quantity: "2.0000", unitPrice: "10.5000000", unitSunatCode: "NIU" },
      { productId: null, description: "Corte", quantity: "1.0000", unitPrice: "4.0000000", unitSunatCode: "ZZ" },
    ],
    payment: { condition: "cash", dueDate: "2026-12-01", instalments: [], payments: [paid()] },
    ...more,
  }) as unknown as SalesDocument;
const products = new Map([["nail", nail]]);

test("has what the closed one had, at the prices that were agreed, ready to be checked", () => {
  const { draft, missing } = draftFrom(closed(), products, party);
  expect(missing).toEqual([]);
  expect(draft).toMatchObject({ type: "factura", customer: { id: "p" }, currency: "PEN" });
  const { request, totals } = checkDraft(draft, { igvPercentage: "18.00", today: "2026-12-30" });
  expect(totals?.total).toBe("25.00");
  // It is hidden, and would come back with a second payment.
  expect(draft.payment.payments).toMatchObject([{ method: "cash", amount: "" }]);
  expect(request?.lines).toEqual([
    { productId: "nail", quantity: "2", unitPrice: "10.50" },
    { description: "Corte", unit: "ZZ", quantity: "1", unitPrice: "4.00" },
  ]);
  expect(request?.payment).toEqual({ condition: "cash", payments: [{ method: "cash" }] });
});

test("says what cannot be sold any more, instead of leaving it out in silence", () => {
  const gone = draftFrom(closed(), new Map([["nail", { ...nail, active: false }]]), {
    ...party,
    deletedAt: "2026-12-20T00:00:00.000Z",
  });
  expect(gone.missing).toEqual(["El cliente Ana", "2 × Clavo"]);
  expect(gone.draft.customer).toBeNull();
  expect(gone.draft.lines).toHaveLength(1);
  expect(draftFrom(closed(), new Map(), null).missing).toHaveLength(2);
  expect(draftFrom(closed({ customer: null }), products, null).missing).toEqual([]);
});

test("keeps how it was paid, without what was collected later", () => {
  const payments = [
    paid({ method: "transfer", reference: "OP-1", amount: "20.00" }),
    paid({ amount: "5.00" }),
    paid({ method: "retention", collectionId: "c" }),
  ];
  const { draft } = draftFrom(
    closed({ payment: { condition: "cash", dueDate: "2026-12-01", instalments: [], payments } }),
    products,
    party,
  );
  expect(draft.payment.payments).toMatchObject([
    { method: "transfer", amount: "20.00", reference: "OP-1" },
    { method: "cash", amount: "5.00" },
  ]);
});

test("a credit sale stays one, with the same days or the same instalments", () => {
  const credit = (instalments: object[]) =>
    draftFrom(
      closed({ payment: { condition: "credit", dueDate: "2026-12-31", instalments, payments: [] } }),
      products,
      party,
    ).draft.payment;
  expect(credit([{ amount: "25.00", dueDate: "2026-12-31" }])).toMatchObject({
    condition: "credit",
    days: "30",
    instalments: [],
  });
  const two = [
    { amount: "10.00", dueDate: "2026-12-15" },
    { amount: "15.00", dueDate: "2026-12-31" },
  ];
  expect(credit(two)).toMatchObject({ condition: "credit", days: "", instalments: two });
});
