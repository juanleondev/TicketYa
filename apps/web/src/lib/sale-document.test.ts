import type { SaleDocument } from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import { documentNotice, documentNumber } from "./sale-document";

const accepted: SaleDocument = {
  ...{
    type: "boleta",
    series: "B001",
    number: 12,
    state: "accepted",
    reason: null,
    void: null,
    voidReason: null,
    creditNotes: [],
  },
};

describe("the document of a sale", () => {
  it("has its number once the ERP gives it", () => {
    expect(documentNumber(accepted)).toBe("B001-00000012");
    expect(documentNumber({ series: null, number: null })).toBeNull();
  });

  it.each<[string, Partial<SaleDocument>, string | null]>([
    ["accepted", {}, null],
    ["voided", { state: "voided", void: "accepted" }, null],
    ["rejected", { state: "rejected", reason: "RUC no existe." }, "RUC no existe."],
    ["without a number", { state: "pending", series: null, number: null }, "El ERP todavía no le da número."],
    ["waiting for SUNAT", { state: "pending" }, "Emitida. SUNAT todavía no responde."],
    [
      "being voided",
      { void: "pending" },
      "La boleta B001-00000012 sigue vigente en SUNAT hasta que termine su anulación en el ERP.",
    ],
    [
      "voided with something to fix",
      { state: "in_review", reason: "Falta el nombre.", void: "pending" },
      "La nota está anulada. Falta terminar de anular su boleta en el ERP.",
    ],
    [
      "stuck being voided",
      { void: "pending", voidReason: "SUNAT no aceptó la nota de crédito." },
      "La boleta B001-00000012 sigue vigente en SUNAT hasta que termine su anulación en el ERP. SUNAT no aceptó la nota de crédito.",
    ],
    ["its void was refused", { void: "rejected", reason: "SUNAT no aceptó." }, "SUNAT no aceptó."],
    [
      "voided before SUNAT answers",
      { state: "pending", void: "pending" },
      "La nota está anulada. Falta terminar de anular su boleta en el ERP.",
    ],
  ])("says what is missing when %s", (_, change, notice) => {
    expect(documentNotice({ ...accepted, ...change })).toBe(notice);
  });
});
