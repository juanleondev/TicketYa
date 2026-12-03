import { describe, expect, it } from "vitest";
import { nextSaleNoteNumber } from "./numbering";

describe("nextSaleNoteNumber", () => {
  it("starts at 1 on a new register", () => {
    expect(nextSaleNoteNumber([])).toBe(1);
    expect(nextSaleNoteNumber([undefined, null, 0])).toBe(1);
  });

  it("continues after the highest known number", () => {
    // Local notes not yet synced are ahead of the server.
    expect(nextSaleNoteNumber([12, 12, 9])).toBe(13);
    // The server knows more (e.g. the register was used from another browser).
    expect(nextSaleNoteNumber([3, 3, 40])).toBe(41);
  });

  it("ignores invalid candidates", () => {
    expect(nextSaleNoteNumber([Number.NaN, 2.5, -4, 7])).toBe(8);
  });
});
