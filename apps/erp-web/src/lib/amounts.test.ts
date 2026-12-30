import { expect, test } from "vitest";
import { parseAmount } from "./amounts";

test("reads amounts as people type them, exactly", () => {
  for (const text of ["1500.5", "1,500.50", " S/ 1500.50 ", "S/.1,500.5", "001500.50"]) {
    expect(parseAmount(text)).toBe("1500.50");
  }
  expect(parseAmount("0")).toBe("0.00");
  expect(parseAmount("999999999999.99")).toBe("999999999999.99");
});

test("never guesses", () => {
  for (const text of ["", "3,45", "1.500,50", "1,50,000", "12.345", "-5", "1e3", "mil", "."]) {
    expect(parseAmount(text)).toBeNull();
  }
});
