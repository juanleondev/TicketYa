import { expect, test } from "vitest";
import { type AdjustmentLine, adjustmentRequest, oppositeLines, signedQuantity, stockAfter } from "./stock-adjustments";

const product = { id: "p1", code: "000001", name: "Clavo", unit: "Unidad" };
const line = (direction: AdjustmentLine["direction"], quantity: string): AdjustmentLine => ({
  product,
  direction,
  quantity,
});

test("what goes out is sent with a minus, and only a quantity above zero is", () => {
  expect(signedQuantity(line("out", "1,008.5"))).toBe("-1008.5");
  expect(signedQuantity(line("in", "3"))).toBe("3");
  for (const wrong of ["", "0", "0.0", "-3", "3,5", "1.12345", "dos", "12345678901"]) {
    expect(signedQuantity(line("in", wrong))).toBeNull();
  }
});

test("says what there would be, below zero too, with exact decimals", () => {
  expect(stockAfter(line("out", "0.1"), "0.3000")).toBe("0.2000");
  expect(stockAfter(line("out", "5"), "3.0000")).toBe("-2.0000");
  expect(stockAfter(line("in", "x"), "3.0000")).toBeNull();
  expect(stockAfter(line("in", "2"), undefined)).toBeNull();
});

test("the opposite of an adjustment leaves the stock as it was", () => {
  const quantities = ["-8.0000", "1200.5000"];
  const lines = oppositeLines({ lines: quantities.map((quantity, i) => ({ id: `${i}`, product, quantity })) });
  expect(lines.map(({ direction, quantity }) => [direction, quantity])).toEqual([
    ["in", "8"],
    ["out", "1,200.5"],
  ]);
  expect(lines.map(signedQuantity)).toEqual(["8", "-1200.5"]);
});

test("is sent only when it is complete", () => {
  const lines = [line("out", "2")];
  expect(adjustmentRequest("w1", "  Se rompieron ", lines)).toEqual({
    warehouseId: "w1",
    reason: "Se rompieron",
    lines: [{ productId: "p1", quantity: "-2" }],
  });
  expect(adjustmentRequest("w1", " ", lines)).toBeNull();
  expect(adjustmentRequest("w1", "Rotura", [])).toBeNull();
  expect(adjustmentRequest("w1", "Rotura", [...lines, line("in", "")])).toBeNull();
});
