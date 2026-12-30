import { expect, it } from "vitest";
import { canIssueGuides, codePattern, NOT_ZEROS, withDocument } from "./despatch-guides";

/** As the browser reads `pattern`. */
const accepts = (pattern: string, value: string) => new RegExp(`^(?:${pattern})$`, "v").test(value);

it("takes codes as people write them, like the API", () => {
  const plate = codePattern("6,8");
  for (const value of ["ABC123", "abc-123", " ABC 123 ", "a-b-c-1-2-3"])
    expect(accepts(plate, value), value).toBe(true);
  for (const value of ["", "ABC12", "ABC123456", "ABC_123", "ABC12Ñ"]) expect(accepts(plate, value), value).toBe(false);
  expect(["000-000", "000001"].map((value) => accepts(NOT_ZEROS + plate, value))).toEqual([false, true]);
  const dni = codePattern("8", "0-9");
  expect(["12345678", "1234 5678", "1234567", "1234567A"].map((value) => accepts(dni, value))).toEqual([
    true,
    true,
    false,
    false,
  ]);
});

it("sends the document of a driver whole", () => {
  const values = { idType: "ce", idNumber: "1234", licence: "Q12345678" };
  expect(withDocument({ licence: "Q12345678" }, values)).toEqual({ licence: "Q12345678" });
  expect(withDocument({ idType: "ce" }, values)).toEqual({ idType: "ce", idNumber: "1234" });
});

it("lets whoever sells or keeps the warehouse issue guides", () => {
  expect(canIssueGuides(["accountant"])).toBe(false);
  expect(canIssueGuides(["accountant", "warehouse"])).toBe(true);
  expect(canIssueGuides([])).toBe(false);
});
