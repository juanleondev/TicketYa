import { describe, expect, it } from "vitest";
import { describeUnsent } from "./unsent";

describe("describeUnsent", () => {
  it("names only what there is", () => {
    const none = { notes: 0, movements: 0, photos: 0, series: [] };
    expect(describeUnsent(none)).toBe("");
    expect(describeUnsent({ ...none, notes: 1 })).toBe("1 nota");
    expect(describeUnsent({ ...none, notes: 2, photos: 1 })).toBe("2 notas y 1 foto");
    expect(describeUnsent({ ...none, notes: 1, movements: 2, photos: 3 })).toBe(
      "1 nota, 2 movimientos de caja y 3 fotos",
    );
  });
});
