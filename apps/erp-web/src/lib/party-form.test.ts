import type { FoundDocument, Party } from "@ticketya/erp-api/schemas/parties";
import { describe, expect, it } from "vitest";
import {
  changeDocument,
  changesOf,
  check,
  differs,
  documentToLookUp,
  fillIn,
  isWrongRuc,
  type PartyValues,
  takeFound,
  valuesOf,
} from "./party-form";

const found: FoundDocument = {
  name: "EMPRESA S.A.C.",
  address: "AV. UNO 1",
  ubigeo: "150101",
  taxStatus: "ACTIVO",
  taxCondition: "HABIDO",
  taxCheckedAt: "2026-12-30T10:00:00.000Z",
};
const party: Party = {
  id: "01900000-0000-7000-8000-000000000101",
  docType: "ruc",
  docNumber: "20999999019",
  name: "Constructora",
  tradeName: null,
  address: null,
  ubigeo: null,
  contactName: null,
  contactPhone: null,
  contactEmail: null,
  taxStatus: "ACTIVO",
  taxCondition: "HABIDO",
  taxCheckedAt: "2026-12-01T10:00:00.000Z",
  isCustomer: true,
  sellerName: null,
  paymentTermDays: 30,
  creditLimit: "5000.00",
  isSupplier: false,
  supplierCurrency: "PEN",
  deletedAt: null,
};
const blank = valuesOf(null, "customer");
const request = (values: PartyValues, credit = true) => {
  const { request, errors } = check(values, credit);
  if (!request) throw new Error(JSON.stringify(errors));
  return request;
};

describe("lookup", () => {
  it("asks only about complete documents that can exist", () => {
    expect(documentToLookUp({ ...blank, docNumber: "2099999901" })).toBeNull();
    expect(documentToLookUp({ ...blank, docNumber: "20 999999-019" })?.docNumber).toBe("20999999019");
    expect(documentToLookUp({ ...blank, docNumber: "20999999018" })).toBeNull();
    expect(isWrongRuc({ ...blank, docNumber: "20999999018" })).toBe(true);
    expect(isWrongRuc({ ...blank, docNumber: "2099" })).toBe(false);
    expect(documentToLookUp({ ...blank, docType: "ce", docNumber: "AB1234" })).toBeNull();
  });

  it("fills in what is empty, never what was typed", () => {
    const values = fillIn({ ...blank, name: "La de Juana" }, null, found);
    expect(values).toMatchObject({ name: "La de Juana", address: "AV. UNO 1", ubigeo: "150101" });
    expect(values.tax?.taxStatus).toBe("ACTIVO");
    expect(takeFound(values, found).name).toBe("EMPRESA S.A.C.");
  });

  it("never mixes an address that was typed with the district of another", () => {
    const values = fillIn({ ...blank, address: "Jr. Bolívar 5, Arequipa" }, null, found);
    expect(values).toMatchObject({ name: "EMPRESA S.A.C.", address: "Jr. Bolívar 5, Arequipa", ubigeo: null });
  });

  it("tells when the name or the place are not the ones that were found", () => {
    const taken = takeFound(blank, found);
    expect(differs(taken, found)).toBe(false);
    expect(differs({ ...taken, name: "Otra" }, found)).toBe(true);
    expect(differs({ ...taken, address: "Jr. Otro 5" }, found)).toBe(true);
    expect(differs({ ...taken, ubigeo: "040101" }, found)).toBe(true);
    // RENIEC gives no address: the one that was typed is not another.
    const person = { ...found, address: null, ubigeo: null };
    expect(differs({ ...taken, address: "Jr. Mío 2" }, person)).toBe(false);
  });

  it("gives back what a party had with its own document", () => {
    const own = { ...party, address: "Av. Arequipa 1", ubigeo: "040101" };
    const other = changeDocument(valuesOf(own, "customer"), { docNumber: "20999999027" }, null, own);
    const back = changeDocument(takeFound(other, found), { docNumber: own.docNumber }, found, own);
    expect(back).toEqual(valuesOf(own, "customer"));
  });

  it("forgets it all with another document, except what was typed", () => {
    const first = {
      ...fillIn({ ...blank, docNumber: "20999999019" }, null, found),
      address: "Jr. Mío 2",
      ubigeo: null,
    };
    // Only a space: the same document.
    expect(changeDocument(first, { docNumber: "20999999019 " }, found, null).name).toBe("EMPRESA S.A.C.");
    const next = changeDocument(first, { docNumber: "2099999901" }, found, null);
    expect(next).toMatchObject({ name: "", address: "Jr. Mío 2", ubigeo: null, tax: null });
  });
});

describe("check", () => {
  it("says what is wrong with each field", () => {
    const wrong = { ...blank, docNumber: "123", contactEmail: "luz@", creditLimit: "3,45", paymentTermDays: "1.5" };
    expect(Object.keys(check(wrong, true).errors ?? {}).sort()).toEqual([
      "contactEmail",
      "creditLimit",
      "docNumber",
      "name",
      "paymentTermDays",
    ]);
  });

  it("leaves the credit out for those who cannot set it", () => {
    const values = { ...blank, docNumber: "20999999019", name: "A", creditLimit: "1,000" };
    expect(request(values).creditLimit).toBe("1000.00");
    expect(request(values, false)).not.toHaveProperty("creditLimit");
  });
});

describe("changesOf", () => {
  const values = valuesOf(party, "customer");

  it("sends only what changed", () => {
    expect(changesOf(party, request(values))).toBeNull();
    expect(changesOf(party, request({ ...values, contactPhone: "999", creditLimit: "6000" }))).toEqual({
      contactPhone: "999",
      creditLimit: "6000.00",
    });
  });

  it("with another document, sends also the credit that the form shows", () => {
    const next = { ...values, docNumber: "20999999027" };
    const document = { docType: "ruc", docNumber: "20999999027" };
    expect(changesOf(party, request(next))).toEqual({ document, paymentTermDays: 30, creditLimit: "5000.00" });
    expect(changesOf(party, request(next, false))).toEqual({ document });
    // The new one has the same status as the previous one: it must be sent too.
    const tax = { taxStatus: "ACTIVO", taxCondition: "HABIDO", taxCheckedAt: "2026-12-30T10:00:00.000Z" };
    expect(changesOf(party, request({ ...next, tax }, false))).toEqual({ document, ...tax });
  });
});
