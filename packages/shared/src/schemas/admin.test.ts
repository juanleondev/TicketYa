import { describe, expect, it } from "vitest";
import {
  createConnectorRequestSchema,
  createExportRequestSchema,
  createRegisterRequestSchema,
  onboardingRequestSchema,
  saleNotesQuerySchema,
  updatePaymentMethodRequestSchema,
  updateSettingsRequestSchema,
} from "./admin";

describe("admin request schemas", () => {
  it("turns empty optional form fields into null and validates the RUC", () => {
    expect(onboardingRequestSchema.parse({ businessName: " Ferretería ", ruc: "", phone: " 999 " })).toEqual({
      businessName: "Ferretería",
      ruc: null,
      phone: "999",
    });
    expect(onboardingRequestSchema.safeParse({ businessName: "X", ruc: "123" }).success).toBe(false);
  });

  it("keeps omitted settings fields undefined so updates are partial", () => {
    expect(updateSettingsRequestSchema.parse({ ticketFooter: "" })).toEqual({ ticketFooter: null });
  });

  it("uppercases and validates register series", () => {
    expect(createRegisterRequestSchema.parse({ storeId: "s", name: "Caja 2", series: " nv02 " }).series).toBe("NV02");
    expect(createRegisterRequestSchema.safeParse({ storeId: "s", name: "Caja 2", series: "NV-02" }).success).toBe(
      false,
    );
  });

  it("coerces sale note query params and rejects inverted ranges", () => {
    expect(saleNotesQuerySchema.parse({ page: "2", from: "2026-12-01" })).toEqual({
      page: 2,
      pageSize: 50,
      from: "2026-12-01",
    });
    expect(saleNotesQuerySchema.safeParse({ from: "2026-12-02", to: "2026-12-01" }).success).toBe(false);
  });

  it("defaults exports to notes not exported yet", () => {
    expect(createExportRequestSchema.parse({ from: "2026-12-01", to: "2026-12-01" }).onlyNotExported).toBe(true);
  });

  it("requires at least one field to update a payment method", () => {
    expect(updatePaymentMethodRequestSchema.safeParse({}).success).toBe(false);
    expect(updatePaymentMethodRequestSchema.safeParse({ active: false }).success).toBe(true);
  });

  it("only accepts known REST providers", () => {
    expect(createConnectorRequestSchema.safeParse({ type: "rest_api", name: "X", provider: "mock" }).success).toBe(
      true,
    );
    expect(createConnectorRequestSchema.safeParse({ type: "rest_api", name: "X", provider: "acme" }).success).toBe(
      false,
    );
  });
});
