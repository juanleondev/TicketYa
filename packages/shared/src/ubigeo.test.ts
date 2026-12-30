import { describe, expect, it } from "vitest";
import { findDistrict, formatDistrict, searchDistricts } from "./ubigeo";
import { UBIGEO_DATA } from "./ubigeo-data";

const labels = (query: string) => searchDistricts(query, 5).map(formatDistrict);

describe("ubigeo", () => {
  it("has every district once, with its province and department", () => {
    const lines = UBIGEO_DATA.trim().split("\n");
    expect(lines.filter((line) => /^\d{2}=\S/.test(line))).toHaveLength(25);
    expect(lines.filter((line) => /^\d{4}=\S/.test(line))).toHaveLength(196);
    const codes = lines.flatMap((line) =>
      line.includes(":")
        ? (line.split(":")[1] ?? "").split("|").map((item) => line.slice(0, 4) + item.slice(0, 2))
        : [],
    );
    expect(codes).toHaveLength(1893);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.every((code) => /^\d{6}$/.test(code) && findDistrict(code)?.name)).toBe(true);
  });

  it("writes the accents of a district like those of its province", () => {
    const plain = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "");
    const all = ["0", "1", "2"].flatMap((digit) => searchDistricts(digit, 5000));
    expect(all).toHaveLength(1893);
    const capitals = all.filter(({ name, province }) => plain(name) === plain(province));
    expect(capitals.length).toBeGreaterThan(100);
    for (const { name, province } of capitals) expect(name).toBe(province);
  });

  it("uses the codes of the INEI, not RENIEC's", () => {
    expect(findDistrict("150122")).toEqual({
      code: "150122",
      name: "Miraflores",
      province: "Lima",
      department: "Lima",
    });
    expect(formatDistrict(findDistrict("070101") as never)).toBe("Callao, Callao, Callao");
    expect(findDistrict("999999")).toBeUndefined();
  });

  it("finds by any words, without accents, the closest name first", () => {
    expect(labels("miraflores lima")[0]).toBe("Miraflores, Lima, Lima");
    expect(labels("  LIMA   miraf")).toContain("Miraflores, Lima, Lima");
    expect(labels("canete")[0]).toContain("Cañete");
    expect(labels("lima")[0]).toBe("Lima, Lima, Lima");
    expect(labels("150122")).toEqual(["Miraflores, Lima, Lima"]);
    expect(labels("xyz")).toEqual([]);
    expect(labels(" ")).toEqual([]);
  });
});
