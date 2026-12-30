import { describe, expect, it } from "vitest";
import type { Payable } from "./payables";
import { checkSupplierPayment, debtAccounts, type SupplierPaymentTyped } from "./supplier-payments";

const payable = (id: string, balance: string, change: Partial<Payable> = {}): Payable => ({
  ...{ id: `debt-${id}`, branchId: "north", currency: "PEN", dueDate: "2026-03-01", amount: "500.00", balance },
  supplier: { id: "s", name: "Proveedor", docNumber: "20999999027" },
  purchase: { id, documentType: "factura", series: "F001", number: id, issueDate: "2026-02-01" },
  ...change,
});

describe("the accounts of a supplier", () => {
  it("separates branches and currencies, and leaves out what the supplier owes", () => {
    const accounts = debtAccounts([
      payable("1", "10.00"),
      payable("2", "20.00", { currency: "USD" }),
      payable("3", "-5.00"),
      payable("4", "40.00", { branchId: "south" }),
      payable("5", "50.00"),
    ]);
    expect(accounts.map(({ key, debts }) => [key, debts.map(({ id }) => id)])).toEqual([
      ["north PEN", ["1", "5"]],
      ["north USD", ["2"]],
      ["south PEN", ["4"]],
    ]);
  });

  it("puts first the purchase it was opened from", () => {
    const accounts = debtAccounts([payable("1", "10.00"), payable("2", "20.00"), payable("3", "5.00")], "3");
    expect(accounts.map(({ debts }) => debts.map(({ id }) => id))).toEqual([["3", "1", "2"]]);
  });
});

describe("a payment", () => {
  const debts = debtAccounts([payable("1", "100.00"), payable("2", "50.00")])[0]?.debts ?? [];
  const good: SupplierPaymentTyped = {
    ...{ method: "transfer", reference: " BCP 1 ", paidDate: "2026-03-05", paid: "120.5" },
    amounts: { "1": "100", "2": "20.50" },
  };
  const check = (change: Partial<SupplierPaymentTyped> = {}) =>
    checkSupplierPayment({ ...good, ...change }, { supplierId: "s", currency: "PEN", debts, today: "2026-03-05" });
  const errorsOf = (change: Partial<SupplierPaymentTyped>) =>
    Object.fromEntries(Object.entries(check(change).errors).map(([key, text]) => [key, text.replace(/\s/g, " ")]));

  it("is sent as the API reads it", () => {
    expect(check().request).toEqual({
      ...{ supplierId: "s", method: "transfer", reference: "BCP 1", paidDate: "2026-03-05" },
      purchases: [
        { purchaseId: "1", amount: "100.00" },
        { purchaseId: "2", amount: "20.50" },
      ],
    });
    expect(check({ method: "cash" }).request?.reference).toBeNull();
    expect(check({ paid: "100", amounts: { "1": "100", "2": "0" } }).request?.purchases).toHaveLength(1);
  });

  it("says what is wrong", () => {
    expect(errorsOf({ paid: "", amounts: {}, method: "", paidDate: "" })).toEqual({
      paid: "Escribe cuánto pagaste.",
      method: "Elige cómo pagaste.",
      paidDate: "Escribe la fecha.",
    });
    expect(errorsOf({ paid: "151" })).toEqual({ paid: "Es más de lo que debes: S/ 150.00." });
    expect(errorsOf({ paid: "130" })).toEqual({ paid: "En las compras repartiste S/ 120.50." });
    expect(errorsOf({ amounts: { "1": "20", "2": "50.01" } })).toEqual({ "2": "Debes S/ 50.00." });
    expect(errorsOf({ paidDate: "2026-03-06" })).toEqual({ paidDate: "No puede ser futura." });
    expect(errorsOf({ paidDate: "1926-03-05" })).toEqual({ paidDate: "Revisa el año." });
  });
});
