import { describe, expect, it } from "vitest";
import { type CartCustomer, cartReducer, emptyCart } from "./cart";
import { checkDocument, chooseDocument, currentRequest, type DocumentChoice, hasFreeLine } from "./document";

const RUC = "20100070970";
const customer = (docType: CartCustomer["docType"], docNumber = "", name = "") => ({ docType, docNumber, name });
const check = (document: DocumentChoice, of: CartCustomer, total = 1000) =>
  checkDocument({ document, customer: of }, total);

describe("checkDocument", () => {
  it("asks nothing for a sale note", () => {
    expect(check("none", customer("ruc", "123"), 90_000)).toBeNull();
  });

  it("needs a RUC that exists and a name for a factura", () => {
    expect(check("factura", customer("ruc", RUC, "Comercial Prueba"))).toBeNull();
    expect(check("factura", customer("ruc", ` ${RUC} `, "Comercial Prueba"))).toBeNull();
    expect(check("factura", customer("ruc"))).toEqual({
      number: "Ingresa el RUC del cliente.",
      name: "Ingresa la razón social del cliente.",
    });
    // One digit away from a real one.
    expect(check("factura", customer("ruc", "20100070971", "Comercial Prueba"))?.number).toMatch(/no es válido/);
    expect(check("factura", customer("ruc", "2010007097", "Comercial Prueba"))?.number).toMatch(/11 dígitos/);
    expect(check("factura", customer("ruc", RUC, "AB"))?.name).toBeTruthy();
  });

  it("needs the customer in a boleta only above S/ 700.00", () => {
    expect(check("boleta", customer("dni"), 70_000)).toBeNull();
    expect(check("boleta", customer("dni"), 70_001)).toEqual({
      number: "Una boleta de más de S/ 700 necesita el documento del cliente.",
      name: "Ingresa el nombre del cliente.",
    });
    expect(check("boleta", customer("dni", "45678912", "Ana Ruiz"), 70_001)).toBeNull();
    expect(check("boleta", customer("ce", "001234567", "Ana Ruiz"), 70_001)).toBeNull();
  });

  it("takes a passport or CE only as the ERP does", () => {
    expect(check("boleta", customer("passport", "ab123456", "John Smith"), 80_000)).toBeNull();
    for (const number of ["AB-1234567", "ABCDEFGHIJ12345"]) {
      expect(check("boleta", customer("passport", number, "John Smith"), 80_000)?.number).toMatch(/4 a 12/);
    }
  });

  it("checks the customer of a small boleta only if there is one", () => {
    expect(check("boleta", customer("dni", "", "Ana"))).toBeNull();
    expect(check("boleta", customer("dni", "4567891", "Ana Ruiz"))?.number).toMatch(/8 dígitos/);
    expect(check("boleta", customer("dni", "45678912"))).toEqual({
      number: null,
      name: "Ingresa el nombre del cliente.",
    });
  });
});

describe("currentRequest", () => {
  it("does not exist without the ERP, even if something was chosen before", () => {
    const request = { document: "factura" as const, customer: customer("ruc", RUC, "Comercial Prueba") };
    expect(currentRequest({ request, customer: null }, null)).toBeNull();
  });

  it("starts with the register's default and the cart's customer", () => {
    const ana = customer("dni", "45678912", "Ana Ruiz");
    expect(currentRequest({ ...emptyCart, customer: ana }, { default: null })?.document).toBe("none");
    expect(currentRequest({ ...emptyCart, customer: ana }, { default: "boleta" })).toEqual({
      document: "boleta",
      customer: ana,
    });
    // A DNI does not serve for a factura.
    expect(currentRequest({ ...emptyCart, customer: ana }, { default: "factura" })?.customer).toEqual(customer("ruc"));
  });

  it("keeps what was chosen until the cart is cleared", () => {
    const request = { document: "factura" as const, customer: customer("ruc", RUC, "Comercial Prueba") };
    const cart = cartReducer(emptyCart, { type: "setRequest", request });
    expect(currentRequest(cart, { default: null })).toEqual(request);
    expect(currentRequest(cartReducer(cart, { type: "clear" }), { default: null })?.document).toBe("none");
  });

  it("does not pass to the next sale when the cart is emptied line by line", () => {
    const request = { document: "factura" as const, customer: customer("ruc", RUC, "Comercial Prueba") };
    let cart = cartReducer(emptyCart, { type: "addFree", id: "a", description: "Hinge", unitPrice: 100 });
    cart = cartReducer(cart, { type: "addFree", id: "b", description: "Drill", unitPrice: 100 });
    cart = cartReducer(cart, { type: "setRequest", request });
    cart = cartReducer(cart, { type: "remove", id: "a" });
    expect(cart.request).toEqual(request);
    expect(cartReducer(cart, { type: "remove", id: "b" }).request).toBeNull();
  });

  it("stays when the sale's customer is saved without changes", () => {
    const ana = customer("dni", "45678912", "Ana Ruiz");
    const request = { document: "factura" as const, customer: customer("ruc", RUC, "Comercial Prueba") };
    const cart = { ...emptyCart, customer: ana, request };
    expect(cartReducer(cart, { type: "setCustomer", customer: { ...ana } }).request).toEqual(request);
  });

  it("forgets the customer typed for the document when the sale's customer changes", () => {
    const request = { document: "boleta" as const, customer: customer("dni", "45678912", "Ana Ruiz") };
    const cart = cartReducer(cartReducer(emptyCart, { type: "setRequest", request }), {
      type: "setCustomer",
      customer: customer("dni", "11223344", "Luis Soto"),
    });
    expect(currentRequest(cart, { default: null })).toMatchObject({
      document: "boleta",
      customer: customer("dni", "11223344", "Luis Soto"),
    });
  });
});

it("chooseDocument keeps a RUC between boleta and factura, and drops a DNI for a factura", () => {
  const company = { document: "boleta" as const, customer: customer("ruc", RUC, "Comercial Prueba") };
  expect(chooseDocument(company, "factura", null).customer).toEqual(company.customer);
  const person = { document: "boleta" as const, customer: customer("dni", "45678912", "Ana Ruiz") };
  const factura = chooseDocument(person, "factura", person.customer);
  expect(factura.customer).toEqual(customer("ruc"));
  // Changing their mind brings back the sale's customer.
  expect(chooseDocument(factura, "boleta", person.customer).customer).toEqual(person.customer);
});

it("chooseDocument gives back what was typed for each document", () => {
  const ana = customer("dni", "45678912", "Ana Ruiz");
  const fixed = { document: "boleta" as const, customer: customer("dni", "45678921", "Ana Ruiz") };
  const factura = chooseDocument(fixed, "factura", ana);
  expect(factura.customer).toEqual(customer("ruc"));
  expect(chooseDocument(factura, "boleta", ana).customer).toEqual(fixed.customer);
  const company = customer("ruc", RUC, "Comercial Prueba");
  const back = chooseDocument({ ...factura, customer: company }, "none", ana);
  expect(back.customer).toEqual(fixed.customer);
  expect(chooseDocument(back, "factura", ana).customer).toEqual(company);
  // A company typed later replaces the one set aside.
  const other = customer("ruc", "20131312955", "Otra Prueba");
  const kept = chooseDocument({ ...back, document: "boleta", customer: other }, "factura", ana);
  expect(chooseDocument(kept, "boleta", ana).customer).toEqual(other);
});

it("hasFreeLine finds a line that ends at zero", () => {
  expect(hasFreeLine([{ quantity: 1, unitPrice: 500, discount: 0 }])).toBe(false);
  expect(hasFreeLine([{ quantity: 1, unitPrice: 500, discount: 500 }])).toBe(true);
  expect(hasFreeLine([{ quantity: 1, unitPrice: 0, discount: 0 }])).toBe(true);
});
