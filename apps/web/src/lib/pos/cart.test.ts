import { saleNoteInputSchema } from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import { buildSaleNoteDraft, type CartAction, type CartState, cartReducer, cartTotals, emptyCart } from "./cart";

const hammer = { id: "p1", name: "Claw hammer", price: 2590, sku: "TLS-100", unit: "unit" };
const cable = { id: "p2", name: "Electric cable 2.5 mm", price: 180, sku: "ELC-010", unit: "m" };

const ITEM_1 = "0190a1b2-0000-7000-8000-000000000001";
const ITEM_2 = "0190a1b2-0000-7000-8000-000000000002";
const ITEM_3 = "0190a1b2-0000-7000-8000-000000000003";

const apply = (actions: CartAction[], state: CartState = emptyCart) => actions.reduce(cartReducer, state);

describe("cartReducer", () => {
  it("adds products and merges repeated scans into one line", () => {
    const cart = apply([
      { type: "addProduct", id: ITEM_1, product: hammer },
      { type: "addProduct", id: ITEM_2, product: hammer },
    ]);
    expect(cart.items).toHaveLength(1);
    expect(cart.items[0]).toMatchObject({ id: ITEM_1, quantity: 2, unitPrice: 2590 });
    expect(cartTotals(cart).total).toBe(5180);
  });

  it("keeps the original price in dollars, and replaces both prices with live ones", () => {
    const bearing = { ...hammer, id: "p9", price: 1500, priceUsd: 400 };
    let cart = apply([{ type: "addProduct", id: ITEM_1, product: bearing }]);
    expect(cart.items[0]).toMatchObject({ unitPrice: 1500, priceUsd: 400 });
    cart = apply(
      [{ type: "addProduct", id: ITEM_2, product: { ...bearing, price: 1875, priceUsd: 500 }, livePrice: true }],
      cart,
    );
    expect(cart.items).toMatchObject([{ quantity: 2, unitPrice: 1875, priceUsd: 500 }]);
  });

  it("supports decimal quantities rounded to 3 decimals", () => {
    const cart = apply([
      { type: "addProduct", id: ITEM_1, product: cable },
      { type: "setQuantity", id: ITEM_1, quantity: 2.55555 },
    ]);
    expect(cart.items[0]?.quantity).toBe(2.556);
    expect(cartTotals(cart).total).toBe(460);
    expect(cartReducer(cart, { type: "setQuantity", id: ITEM_1, quantity: 0 })).toBe(cart);
  });

  it("adds free items with an editable price; catalog prices stay fixed", () => {
    const cart = apply([
      { type: "addFree", id: ITEM_1, description: "  Custom key copy ", unitPrice: 800 },
      { type: "addProduct", id: ITEM_2, product: hammer },
      { type: "setUnitPrice", id: ITEM_1, unitPrice: 1000 },
      { type: "setUnitPrice", id: ITEM_2, unitPrice: 1 },
    ]);
    expect(cart.items.map((item) => [item.description, item.productId, item.unitPrice])).toEqual([
      ["Custom key copy", null, 1000],
      ["Claw hammer", "p1", 2590],
    ]);
    expect(cartReducer(cart, { type: "addFree", id: ITEM_3, description: " ", unitPrice: 100 })).toBe(cart);
  });

  it("clamps item and note discounts so the total never goes negative", () => {
    let cart = apply([
      { type: "addProduct", id: ITEM_1, product: hammer },
      { type: "setItemDiscount", id: ITEM_1, discount: 5000 },
    ]);
    expect(cart.items[0]?.discount).toBe(2590);

    cart = apply(
      [
        { type: "setItemDiscount", id: ITEM_1, discount: 590 },
        { type: "setNoteDiscount", discount: 9999 },
      ],
      cart,
    );
    expect(cart.discount).toBe(2000);
    expect(cartTotals(cart).total).toBe(0);

    // Lowering the quantity lowers the discounts that no longer fit.
    cart = apply(
      [
        { type: "setItemDiscount", id: ITEM_1, discount: 0 },
        { type: "setNoteDiscount", discount: 2000 },
        { type: "addProduct", id: ITEM_2, product: cable },
        { type: "remove", id: ITEM_1 },
      ],
      cart,
    );
    expect(cart.discount).toBe(180);
  });

  it("clears everything", () => {
    const cart = apply([
      { type: "addProduct", id: ITEM_1, product: hammer },
      { type: "setCustomer", customer: { docType: "dni", docNumber: "12345678", name: "Ana" } },
      { type: "clear" },
    ]);
    expect(cart).toEqual(emptyCart);
  });
});

describe("buildSaleNoteDraft", () => {
  it("builds a note that passes the shared schema once numbered", () => {
    const cart = apply([
      { type: "addProduct", id: ITEM_1, product: hammer },
      { type: "addFree", id: ITEM_2, description: "Glass cut", unitPrice: 1200 },
      { type: "setItemDiscount", id: ITEM_2, discount: 200 },
      { type: "setNoteDiscount", discount: 90 },
      { type: "setCustomer", customer: { docType: "ruc", docNumber: " 20123456789 ", name: "" } },
    ]);
    const total = cartTotals(cart).total;
    expect(total).toBe(3500);
    const draft = buildSaleNoteDraft(cart, {
      storeId: "store-1",
      registerId: "register-1",
      series: "NV01",
      sellerId: "seller-1",
      payments: [{ id: ITEM_3, paymentMethodId: "cash", amount: total, reference: null }],
      tendered: 4000,
      issuedAt: "2026-12-02T15:00:00.000Z",
      newId: () => "0190a1b2-0000-7000-8000-0000000000ff",
    });
    expect(draft.customer).toEqual({ docType: "ruc", docNumber: "20123456789", name: null });
    expect(saleNoteInputSchema.safeParse({ ...draft, number: 1 }).success).toBe(true);
  });

  it("drops an empty customer", () => {
    const cart = apply([{ type: "setCustomer", customer: { docType: "dni", docNumber: " ", name: "" } }]);
    const draft = buildSaleNoteDraft(cart, {
      storeId: "s",
      registerId: "r",
      series: "NV01",
      sellerId: "u",
      payments: [],
      tendered: null,
      issuedAt: "2026-12-02T15:00:00.000Z",
      newId: () => "id",
    });
    expect(draft.customer).toBeNull();
  });
});
