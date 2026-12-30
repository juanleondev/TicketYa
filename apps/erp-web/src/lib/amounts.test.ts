import { expect, test } from "vitest";
import { formatAmount, formatMoney, formatQuantity, formatUnitPrice, parseAmount } from "./amounts";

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

test("keeps the decimals of each kind, and rejects more instead of rounding", () => {
  expect(parseAmount("3.7500000", "price")).toBe("3.75");
  expect(parseAmount("0.1234567", "price")).toBe("0.1234567");
  expect(parseAmount("0.12345678", "price")).toBeNull();
  expect(parseAmount("1,200.0000", "quantity")).toBe("1200");
  expect(parseAmount("0.0625", "quantity")).toBe("0.0625");
  expect(parseAmount("0.00001", "quantity")).toBeNull();
});

test("shows thousands, and what cannot be read as it was typed", () => {
  expect(formatAmount("1500.5")).toBe("1,500.50");
  expect(formatAmount("999999999999.99")).toBe("999,999,999,999.99");
  expect(formatAmount("1234567.1234567", "price")).toBe("1,234,567.1234567");
  expect(formatAmount("12000", "quantity")).toBe("12,000");
  expect(formatAmount("3,45")).toBe("3,45");
  expect(formatAmount("")).toBe("");
});

test("writes amounts and quantities", () => {
  const plain = (text: string) => text.replaceAll("\u00a0", " ");
  expect(plain(formatMoney("1250.50", "PEN"))).toBe("S/ 1,250.50");
  expect(plain(formatMoney("1250.50", "USD"))).toBe("US$ 1,250.50");
  expect([formatQuantity("12.0000"), formatQuantity("-1250.5000")]).toEqual(["12", "-1,250.5"]);
});

test("a symbol of another currency is never ignored, nor a decimal comma", () => {
  expect(parseAmount("US$ 10", "price", "USD")).toBe("10.00");
  expect(parseAmount("$10.5", "price", "USD")).toBe("10.50");
  expect(parseAmount("S/ 45.90", "price", "USD")).toBeNull();
  expect(parseAmount("US$ 10", "price")).toBeNull();
  expect(parseAmount("S/ 3", "quantity")).toBeNull();
  expect(parseAmount("0,250", "quantity")).toBeNull();
  expect(parseAmount("0,250")).toBeNull();
});

test("a unit price keeps its decimals", () => {
  const plain = (price: string, currency: "PEN" | "USD") => formatUnitPrice(price, currency).replace("\u00a0", " ");
  expect(plain("0.0350000", "PEN")).toBe("S/ 0.035");
  expect(plain("1250.5000000", "USD")).toBe("US$ 1,250.50");
});
