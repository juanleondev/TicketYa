import { describe, expect, it } from "vitest";
import { isValidRuc } from "./ruc";

describe("isValidRuc", () => {
  // SUNAT's own RUC, and invented ones that cover the special remainders (check digits 0 and 1).
  it.each(["20131312955", "20999999990", "20999999001", "10123456781"])("accepts %s", (ruc) => {
    expect(isValidRuc(ruc)).toBe(true);
  });

  it("accepts exactly one check digit for each number", () => {
    for (const start of ["2099999990", "2099999991", "1000000000", "1512345678", "1787654321"]) {
      const valid = Array.from({ length: 10 }, (_, digit) => `${start}${digit}`).filter(isValidRuc);
      expect(valid).toHaveLength(1);
    }
  });

  it.each(["20131312954", "2013131295", "201313129555", "30131312955", "2013131295a", " 20131312955", ""])(
    "rejects %j",
    (ruc) => {
      expect(isValidRuc(ruc)).toBe(false);
    },
  );
});
