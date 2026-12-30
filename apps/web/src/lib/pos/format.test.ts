import type { SaleNoteInput, TicketSettings } from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import { validateCustomer } from "./customer";
import { centsToInput, formatQuantity, parseQuantity, parseSoles } from "./money";
import { buildTicketData } from "./ticket";

describe("parseSoles", () => {
  it("parses what sellers type into céntimos", () => {
    expect(parseSoles("12")).toBe(1200);
    expect(parseSoles("12.5")).toBe(1250);
    expect(parseSoles("12,05")).toBe(1205);
    expect(parseSoles(" S/ 0.99 ")).toBe(99);
    expect(parseSoles("12.")).toBe(1200);
  });

  it("rejects invalid input", () => {
    for (const input of ["", "abc", "-1", "1.234", "1,2,3", "1e3"]) expect(parseSoles(input)).toBeNull();
  });

  it("formats céntimos for inputs", () => {
    expect(centsToInput(1205)).toBe("12.05");
  });
});

describe("parseQuantity", () => {
  it("accepts positive decimals with up to 3 places", () => {
    expect(parseQuantity("2")).toBe(2);
    expect(parseQuantity("1,5")).toBe(1.5);
    expect(parseQuantity("0.125")).toBe(0.125);
    expect(parseQuantity("0")).toBeNull();
    expect(parseQuantity("1.2345")).toBeNull();
    expect(formatQuantity(2.5)).toBe("2.5");
  });
});

describe("validateCustomer", () => {
  it("validates document numbers by type", () => {
    expect(validateCustomer({ docType: "dni", docNumber: "12345678", name: "Ana" })).toBeNull();
    expect(validateCustomer({ docType: "dni", docNumber: "1234", name: "" })).toBe("El DNI debe tener 8 dígitos.");
    expect(validateCustomer({ docType: "ruc", docNumber: "2012345678", name: "" })).toBe(
      "El RUC debe tener 11 dígitos.",
    );
    expect(validateCustomer({ docType: "passport", docNumber: "AB123456", name: "" })).toBeNull();
    expect(validateCustomer({ docType: null, docNumber: "", name: "Walk-in customer" })).toBeNull();
    expect(validateCustomer({ docType: null, docNumber: "123", name: "" })).toBe("Elige el tipo de documento.");
  });
});

describe("buildTicketData", () => {
  const settings: TicketSettings = {
    businessName: "Hardware Store Demo",
    ruc: "20123456789",
    address: null,
    phone: "01 555 1234",
    ticketWidth: "58",
    ticketFooter: "Thanks for your purchase",
    hasLogo: true,
    logoVersion: "1",
  };
  const note: SaleNoteInput = {
    id: "n1",
    storeId: "s1",
    registerId: "r1",
    series: "NV01",
    number: 42,
    sellerId: "u1",
    customer: { docType: "dni", docNumber: "12345678", name: "Ana Torres" },
    items: [
      { id: "i1", productId: "p1", description: "Claw hammer", quantity: 2, unitPrice: 2590, discount: 180 },
      { id: "i2", productId: null, description: "Glass cut", quantity: 1.5, unitPrice: 1000, discount: 0 },
    ],
    payments: [{ id: "pay1", paymentMethodId: "cash", amount: 6400, reference: null }],
    discount: 100,
    tendered: 7000,
    note: null,
    // 2026-12-02 10:05 in Lima.
    issuedAt: "2026-12-02T15:05:00.000Z",
  };

  it("formats every printed field", () => {
    const ticket = buildTicketData(
      { ...note, printInfo: { sellerName: "Luis", paymentMethodNames: { cash: "Efectivo" }, change: 600 } },
      { settings, store: { address: "Av. Example 123", phone: null }, logoDataUrl: "data:image/png;base64,AA==" },
    );
    expect(ticket).toMatchObject({
      width: "58",
      logoDataUrl: "data:image/png;base64,AA==",
      address: "Av. Example 123",
      number: "NV01-00000042",
      issuedAt: "02/12/2026 10:05",
      sellerName: "Luis",
      customer: { document: "DNI 12345678", name: "Ana Torres" },
      footer: "Thanks for your purchase",
    });
    expect(ticket.items[0]).toMatchObject({ detail: "2 x S/ 25.90", discount: "-S/ 1.80", total: "S/ 50.00" });
    expect(ticket.items[1]?.detail).toBe("1.5 x S/ 10.00");
    expect(ticket.subtotal).toBe("S/ 66.80");
    expect(ticket.discount).toBe("-S/ 2.80");
    expect(ticket.total).toBe("S/ 64.00");
    expect(ticket.payments).toEqual([{ id: "pay1", name: "Efectivo", amount: "S/ 64.00", reference: null }]);
    expect(ticket.tendered).toBe("S/ 70.00");
    expect(ticket.change).toBe("S/ 6.00");
  });

  it("prints the store's address and phone, with the business ones as fallback", () => {
    const business = { ...settings, address: "Av. Business 1" };
    const build = (store?: { address: string | null; phone?: string | null } | null) => {
      const { address, phone } = buildTicketData(note, { settings: business, store });
      return [address, phone];
    };
    expect(build({ address: "Jr. Store 2", phone: "01 222" })).toEqual(["Jr. Store 2", "01 222"]);
    expect(build({ address: null, phone: null })).toEqual(["Av. Business 1", "01 555 1234"]);
    // A bootstrap cached before stores had a phone.
    expect(build({ address: "Jr. Store 2" })).toEqual(["Jr. Store 2", "01 555 1234"]);
    expect(build(null)).toEqual(["Av. Business 1", "01 555 1234"]);
  });

  it("works for notes without print info or logo", () => {
    const ticket = buildTicketData(
      { ...note, customer: null, tendered: null },
      { settings: { ...settings, hasLogo: false } },
    );
    expect(ticket.logoDataUrl).toBeNull();
    expect(ticket.sellerName).toBeNull();
    expect(ticket.customer).toBeNull();
    expect(ticket.payments[0]?.name).toBe("Pago");
    expect(ticket.change).toBeNull();
  });
});
