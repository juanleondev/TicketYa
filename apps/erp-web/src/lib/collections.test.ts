import { expect, test } from "vitest";
import { canSeeDebts, describeEntry, type Entry, explainEntry, statementSheets } from "./collections";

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
