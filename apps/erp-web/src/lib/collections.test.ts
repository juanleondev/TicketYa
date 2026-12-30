import { expect, test } from "vitest";
import {
  canSeeDebts,
  checkCollection,
  checkRefund,
  describeEntry,
  documentName,
  type Entry,
  explainEntry,
  owedOf,
  type PaymentTyped,
  type RefundTyped,
  spreadPayment,
  statementSheets,
  type UnpaidDocument,
  unpaidAccounts,
} from "./collections";

const sale: Entry = {
  ...{
    kind: "sale",
    id: "1",
    date: "2026-03-01",
    dueDate: "2026-03-31",
    instalments: 1,
    method: null,
    reference: null,
  },
  documents: [{ type: "boleta", series: "B001", number: 7 }],
  ...{ amount: "100.00", balance: "150.00" },
};
const collection: Entry = {
  ...{
    kind: "collection",
    id: "2",
    date: "2026-03-05",
    dueDate: null,
    instalments: null,
    method: "retention",
    reference: "R001-9",
  },
  documents: [...sale.documents, { type: "factura", series: "F001", number: 12 }],
  ...{ amount: "-30.50", balance: "119.50" },
};

test("says what each line of a statement is", () => {
  expect([describeEntry(sale), explainEntry(sale)]).toEqual(["Boleta B001-7", "Vence el 31/03/2026"]);
  expect(explainEntry({ ...sale, instalments: 3 })).toBe("En 3 cuotas, la última vence el 31/03/2026");
  expect([describeEntry(collection), explainEntry(collection)]).toEqual([
    "Cobro: Retención R001-9",
    "Paga B001-7, F001-12",
  ]);
  const credit = (type: "factura_credit_note" | "factura"): Entry => ({
    ...{ ...collection, kind: "credit", method: null, reference: null },
    documents: [{ type, series: type === "factura" ? "F001" : "FC01", number: 3 }],
  });
  expect(describeEntry(credit("factura_credit_note"))).toBe("Nota de crédito FC01-3");
  expect(describeEntry(credit("factura"))).toBe("Anulación: Factura F001-3");
  expect(explainEntry(credit("factura"))).toBe("Baja la deuda");
  expect(describeEntry({ ...collection, method: "cash", reference: null })).toBe("Cobro: Efectivo");
});

test("exports each currency in its own sheet, with exact amounts", () => {
  const account = {
    currency: "USD",
    opening: "50.00",
    charged: "100.00",
    collected: "30.50",
    credited: "0.00",
  } as const;
  const [sheet, ...others] = statementSheets({
    ...{ from: "2026-03-01", to: "2026-03-31" },
    accounts: [{ ...account, closing: "119.50", entries: [sale, collection] }],
  });
  expect(others).toEqual([]);
  expect(sheet?.name).toBe("Dólares");
  const value = (amount: string) => ({ type: "decimal", value: amount });
  const day = (serial: number) => ({ type: "date", value: serial });
  expect(sheet?.rows).toEqual([
    [day(46082), "Saldo anterior", null, null, null, null, null, value("50.00")],
    [day(46082), "Boleta B001-7", "B001-7", 1, day(46112), value("100.00"), null, value("150.00")],
    [day(46086), "Cobro: Retención R001-9", "B001-7, F001-12", null, null, null, value("30.50"), value("119.50")],
    [day(46112), "Saldo final", null, null, null, null, null, value("119.50")],
  ]);
});

test("the warehouse does not see debts", () => {
  expect(canSeeDebts(["warehouse"])).toBe(false);
  expect(canSeeDebts(["warehouse", "sales"])).toBe(true);
  expect([canSeeDebts(["owner"]), canSeeDebts(["accountant"])]).toEqual([true, true]);
});

const debt = (id: string, balance: string, dueDate: string, more: Partial<UnpaidDocument> = {}): UnpaidDocument => ({
  ...{ id, branchId: "a", type: "factura", series: "F001", number: Number(id), currency: "PEN" },
  payment: { balance, nextDueDate: dueDate },
  ...more,
});

test("groups what is owed by branch and currency, first what is due before", () => {
  const debts = [
    debt("3", "30", "2026-03-01"),
    debt("10", "5", "2026-02-01"),
    debt("2", "20.10", "2026-02-01"),
    debt("4", "7", "2026-01-01", { currency: "USD" }),
    debt("5", "9", "2026-04-01", { branchId: "b" }),
  ];
  const accounts = unpaidAccounts(debts);
  expect(accounts.map(({ key, documents }) => [key, documents.map(({ id }) => id)])).toEqual([
    ["a USD", ["4"]],
    ["a PEN", ["2", "10", "3"]],
    ["b PEN", ["5"]],
  ]);
  expect(owedOf(accounts[1]?.documents ?? [])).toBe("55.10");
});

const documents = [debt("1", "100.10", "2026-01-01"), debt("2", "50", "2026-02-01"), debt("3", "9", "2026-03-01")];

test("spreads the money over the documents in their order", () => {
  expect(spreadPayment("120", documents, "PEN")).toEqual({ 1: "100.10", 2: "19.90" });
  expect(spreadPayment("0.10", documents, "PEN")).toEqual({ 1: "0.10" });
  expect(spreadPayment("1000", documents, "PEN")).toEqual({ 1: "100.10", 2: "50.00", 3: "9.00" });
  expect(spreadPayment("abc", documents, "PEN")).toEqual({});
});

test("sends a payment only when everything adds up", () => {
  const good: PaymentTyped = {
    ...{ method: "transfer", reference: " BCP 1 ", receivedDate: "2026-03-05", received: "120.00" },
    amounts: { 1: "100.10", 2: "19.90", 3: "" },
  };
  const check = (change: Partial<PaymentTyped> = {}) =>
    checkCollection({ ...good, ...change }, { customerId: "c", currency: "PEN", documents, today: "2026-03-05" });
  const paid = [
    { documentId: "1", amount: "100.10" },
    { documentId: "2", amount: "19.90" },
  ];
  const request = { customerId: "c", method: "transfer", receivedDate: "2026-03-05", documents: paid };
  expect(check()).toEqual({ errors: {}, request: { ...request, reference: "BCP 1" } });
  // The number of an operation typed before choosing cash.
  expect(check({ method: "cash" }).request).toEqual({ ...request, method: "cash" });

  const errors = (change: Partial<PaymentTyped>) => {
    const checked = check(change);
    expect(checked.request).toBeNull();
    return Object.keys(checked.errors);
  };
  expect(errors({ method: "" })).toEqual(["method"]);
  expect(errors({ receivedDate: "2026-03-06" })).toEqual(["receivedDate"]);
  expect(errors({ receivedDate: "ayer" })).toEqual(["receivedDate"]);
  expect(errors({ received: "0", amounts: {} })).toEqual(["received"]);
  expect(check({ received: "120,50", amounts: {} }).errors.received).toContain("válido");
  expect(errors({ received: "500" })).toEqual(["received"]);
  // The two amounts no longer match.
  expect(errors({ received: "119" })).toEqual(["received"]);
  expect(errors({ amounts: { 1: "100.11", 2: "19.89" } })).toEqual(["1"]);
  expect(errors({ amounts: { ...good.amounts, 3: "nueve" } })).toEqual(["3"]);
});

test("sends a refund only of what is left, and not before the sale", () => {
  const good: RefundTyped = { amount: "30.5", date: "2026-03-05", method: "transfer", reference: " BCP 1 " };
  const credit = { creditId: "c", currency: "PEN", pending: "69.50", soldDate: "2026-03-01" } as const;
  const check = (change: Partial<RefundTyped> = {}) => checkRefund({ ...good, ...change }, credit, "2026-03-05");
  const request = { creditId: "c", amount: "30.50", method: "transfer", refundedDate: "2026-03-05" };
  expect(check()).toEqual({ errors: {}, request: { ...request, reference: "BCP 1" } });
  // The number of an operation typed before choosing cash.
  expect(check({ method: "cash" }).request).toEqual({ ...request, method: "cash" });
  expect(check({ amount: "69.50", date: "2026-03-01" }).errors).toEqual({});

  const errors = (change: Partial<RefundTyped>) => {
    const checked = check(change);
    expect(checked.request).toBeNull();
    return Object.keys(checked.errors);
  };
  for (const amount of ["", "0", "x", "69.51"]) expect(errors({ amount }), amount).toEqual(["amount"]);
  for (const date of ["", "2026-03-06", "2026-02-28"]) expect(errors({ date }), date).toEqual(["date"]);
  expect(errors({ method: "" })).toEqual(["method"]);
});

test("names each document", () => {
  const name = (type: Parameters<typeof documentName>[0]["type"]) => documentName({ type, series: "X001", number: 2 });
  expect(name("factura")).toBe("Factura X001-2");
  expect(name("boleta")).toBe("Boleta X001-2");
  expect(name("boleta_credit_note")).toBe("Nota de crédito X001-2");
});
