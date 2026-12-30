import { expect, test } from "vitest";
import { formatMoney, formatQuantity, parseAmount, parsePositive } from "./amounts";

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

test("reads prices and quantities, never zero nor with more digits than fit", () => {
  const read = (text: string) => parsePositive(text, { digits: 4, decimals: 3 });
  expect(["1,250.50", " S/ 007 ", ".5", "0.125", "2.1000"].map(read)).toEqual(["1250.5", "7", "0.5", "0.125", "2.1"]);
  for (const text of ["", "0", "0.000", "3,45", "1.2345", "12345", "-1", "1e3", "1.", "."])
    expect(read(text)).toBeNull();
});

test("writes amounts and quantities", () => {
  const plain = (text: string) => text.replaceAll("\u00a0", " ");
  expect(plain(formatMoney("1250.50", "PEN"))).toBe("S/ 1,250.50");
  expect(plain(formatMoney("1250.50", "USD"))).toBe("US$ 1,250.50");
  expect([formatQuantity("12.0000"), formatQuantity("-1250.5000")]).toEqual(["12", "-1,250.5"]);
});
