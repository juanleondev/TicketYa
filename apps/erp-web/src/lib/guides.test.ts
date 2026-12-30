import { describe, expect, it } from "vitest";
import { describeGuideReason, describeLeaving, formatWeight, guideFileName } from "./guides";

describe("guides", () => {
  it("names the reason", () => {
    const reason = (kind: "sale" | "branch_transfer" | "other", description: string | null = null) => ({
      kind,
      description,
    });
    expect(describeGuideReason({ reason: reason("sale"), transfer: null })).toBe("Venta");
    expect(describeGuideReason({ reason: reason("other", "Préstamo"), transfer: null })).toBe("Préstamo");
    expect(describeGuideReason({ reason: reason("branch_transfer"), transfer: { id: "x", number: 4 } })).toBe(
      "Traslado N.º 4",
    );
  });
  it("writes the weight", () => {
    expect(formatWeight({ value: "1200.500", unit: "KGM" })).toBe("1,200.5 kg");
    expect(formatWeight({ value: "1.000", unit: "TNE" })).toBe("1 tonelada");
    expect(formatWeight({ value: "2.000", unit: "TNE" })).toBe("2 toneladas");
  });
  it("names its files as SUNAT does", () => {
    const issuer = { ruc: "20999999991", name: "x", address: null, ubigeo: null, establishmentCode: "0000" };
    expect(guideFileName({ issuer, series: "T001", number: 12 })).toBe("20999999991-09-T001-12");
  });
  it("warns until SUNAT accepts it", () => {
    expect(describeLeaving("accepted")).toBeNull();
    expect(describeLeaving("pending")).toContain("hasta que SUNAT acepte");
    expect(describeLeaving("rejected")).toContain("no tiene validez");
    expect(describeLeaving("cancelled")).toContain("no tiene validez");
  });
});
