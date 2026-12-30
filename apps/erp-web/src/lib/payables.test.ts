import { expect, test } from "vitest";
import { daysLate, explainDueDate } from "./payables";

const today = "2026-03-01";
const due = (dueDate: string, balance = "10.00") => ({ dueDate, balance });

test("says when each debt is due", () => {
  const days = ["2026-02-20", "2026-02-28", "2026-03-01", "2026-03-02", "2026-03-08", "2026-03-09"];
  expect(days.map((day) => explainDueDate(due(day), today))).toEqual([
    "Venció hace 9 días",
    "Venció ayer",
    "Vence hoy",
    "Vence mañana",
    "Vence en 7 días",
    "",
  ]);
  expect(days.map((day) => daysLate(due(day), today))).toEqual([9, 1, 0, 0, 0, 0]);
});

test("nothing is late once it is not owed", () => {
  for (const balance of ["0.00", "-5.00"]) {
    expect([explainDueDate(due("2026-01-01", balance), today), daysLate(due("2026-01-01", balance), today)]).toEqual([
      "",
      0,
    ]);
  }
});
