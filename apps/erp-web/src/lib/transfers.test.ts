import { expect, test } from "vitest";
import { subtract } from "./stock";
import { checkQuantity, describeStatus, differenceOf, lacksGuide } from "./transfers";

test("subtracts without losing digits", () => {
  expect(subtract("10.0000", "2.5")).toBe("7.5");
  expect(subtract("0.1", "0.3")).toBe("-0.2");
  expect(subtract("-3.0000", "0.0001")).toBe("-3.0001");
  expect(subtract("9999999999.9999", "0.0001")).toBe("9999999999.9998");
  expect(subtract("5.0000", "5")).toBe("0");
});

test("says what is wrong with a quantity", () => {
  for (const text of ["1", "1,500.5", "0.0001", "9999999999"]) expect(checkQuantity(text), text).toBeNull();
  for (const text of ["", "x", "-1", "1.23456", "10000000000", "0"]) expect(checkQuantity(text), text).not.toBeNull();
  expect(checkQuantity("0", { zero: true })).toBeNull();
});

test("compares what arrived with what was sent", () => {
  expect(differenceOf("10.0000", "8")).toBe("-2");
  expect(differenceOf("10.0000", "10.0000")).toBe("0");
  expect(differenceOf("10.0000", null)).toBeNull();
  expect(differenceOf("10.0000", "x")).toBeNull();
  expect(describeStatus({ status: "received", hasDifferences: true })).toBe("Recibido con diferencias");
  expect(describeStatus({ status: "sent", hasDifferences: false })).toBe("En camino");
});

test("only what is on the road to another branch, without a guide that counts, lacks one", () => {
  const end = (id: string) => ({ branch: { id, name: id }, warehouse: { id: `w-${id}`, name: "Principal" } });
  const transfer = { status: "sent" as const, from: end("a"), to: end("b"), guide: null };
  const guide = (status: "pending" | "accepted" | "rejected") => ({ id: "g", series: "T001", number: 1, status });
  expect(lacksGuide(transfer)).toBe(true);
  expect(lacksGuide({ ...transfer, guide: guide("rejected") })).toBe(true);
  expect(lacksGuide({ ...transfer, guide: guide("pending") })).toBe(false);
  expect(lacksGuide({ ...transfer, guide: guide("accepted") })).toBe(false);
  expect(lacksGuide({ ...transfer, to: end("a") })).toBe(false);
  expect(lacksGuide({ ...transfer, status: "received" })).toBe(false);
});
