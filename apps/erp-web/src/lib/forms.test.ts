import { describe, expect, it } from "vitest";
import { changesFrom, optionalText, text } from "./forms";

describe("forms", () => {
  it("trims text, and an empty optional field is null", () => {
    const data = new FormData();
    data.set("name", "  Ana ");
    data.set("phone", "  ");
    expect(text(data, "name")).toBe("Ana");
    expect(text(data, "missing")).toBe("");
    expect(optionalText(data, "phone")).toBeNull();
  });

  it("sends only what changed", () => {
    const before = { id: "1", name: "A", phone: "1" as string | null };
    expect(changesFrom(before, { name: "A", phone: null })).toEqual({ phone: null });
    expect(changesFrom(before, { name: "A", phone: "1" })).toBeNull();
  });
});
