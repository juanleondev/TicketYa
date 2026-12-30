import {
  computeSaleNoteTotals,
  lineTotal,
  paymentMethodKindSchema,
  productInputSchema,
  saleNoteInputSchema,
} from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import {
  ContractError,
  createMessage,
  fitsInQueue,
  type Message,
  messageSchemas,
  parseMessage,
  salePaymentSchema,
} from "./index";
import { samples } from "./samples";

function failure(input: unknown): ContractError {
  try {
    parseMessage(input);
  } catch (error) {
    if (error instanceof ContractError) return error;
    throw error;
  }
  throw new Error("Expected the message to be rejected");
}

const sale = samples.saleWithFactura;
const status = samples.documentAccepted;
const withData = (message: Message, data: object) => ({ ...message, data: { ...message.data, ...data } });

describe("samples", () => {
  it.each(Object.entries(samples))("%s survives JSON and its schema unchanged", (_name, message) => {
    expect(parseMessage(JSON.parse(JSON.stringify(message)))).toEqual(message);
  });

  it("cover every message type and use each id once", () => {
    const all = Object.values(samples);
    expect(new Set(all.map((message) => message.type))).toEqual(new Set(Object.keys(messageSchemas)));
    expect(new Set(all.map((message) => message.id)).size).toBe(all.length);
  });
});

it("takes out of the texts what a database would refuse", () => {
  const [item, ...items] = sale.data.items;
  const dirty = withData(sale, {
    note: "Entregar\0 hoy \ud83d",
    customer: { ...sale.data.customer, name: "\0Ana" },
    items: [{ ...item, description: "Taladro\0\0" }, ...items],
  });
  expect(parseMessage(dirty).data).toMatchObject({
    note: "Entregar hoy \ufffd",
    customer: { name: "Ana" },
    items: [{ description: "Taladro" }, {}, {}],
  });
});

describe("envelope", () => {
  it("rejects an unknown version with a clear error that keeps the id", () => {
    const error = failure({ ...sale, version: 2 });
    expect(error.code).toBe("unknown_version");
    expect(error.message).toBe('Unknown version 2 of "sale_note.issued" (known: 1)');
    expect(error.messageId).toBe(sale.id);
  });

  it.each(["sale_note.paid", "toString", "__proto__"])("rejects the unknown type %s", (type) => {
    expect(failure({ ...sale, type }).code).toBe("unknown_type");
  });

  it.each(["id", "type", "version", "tenantId", "occurredAt"])("requires %s", (field) => {
    const error = failure({ ...sale, [field]: undefined });
    expect(error.code).toBe("invalid_envelope");
    expect(error.message).toContain(field);
  });

  it("keeps the id of a message whose envelope is wrong, so it can be answered", () => {
    expect(failure({ ...sale, tenantId: "" }).messageId).toBe(sale.id);
    expect(failure({ ...sale, id: "x" }).messageId).toBeNull();
  });

  it.each([null, undefined, "text", [], {}])("rejects %j", (input) => {
    expect(failure(input).code).toBe("invalid_envelope");
  });
});

describe("catalog", () => {
  it("always gives a cursor, or the next sync would start over", () => {
    expect(failure(withData(samples.catalogChanges, { cursor: null })).code).toBe("invalid_data");
  });

  it("never carries a cost, even if the sender includes one", () => {
    const [product] = samples.catalogChanges.data.products;
    const message = createMessage(
      withData(samples.catalogChanges, { products: [{ ...product, cost: 18_000 }], averageCost: 1 }) as Message,
    );
    expect(JSON.stringify(message)).not.toMatch(/cost/i);
  });

  it("fits TicketYa's product input", () => {
    for (const { id, salePrice, salePriceUsd, updatedAt, stock: _stock, ...rest } of samples.catalogChanges.data
      .products) {
      const input = { ...rest, externalId: id, price: salePrice, priceUsd: salePriceUsd, sourceUpdatedAt: updatedAt };
      expect(productInputSchema.parse(input)).toEqual(input);
    }
  });
});

describe("sale issued", () => {
  it.each([samples.saleWithFactura, samples.saleWithoutDocument])("has TicketYa's own totals ($id)", ({ data }) => {
    const totals = computeSaleNoteTotals(data.items, data.discount);
    expect(data).toMatchObject({
      subtotal: totals.subtotal,
      itemsDiscount: totals.itemsDiscount,
      discount: totals.noteDiscount,
      total: totals.total,
    });
    for (const item of data.items) expect(item.total).toBe(lineTotal(item));
  });

  it("accepts the amounts of any sale note TicketYa accepts", () => {
    let seed = 7;
    const random = (max: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % max;
    };
    for (let n = 0; n < 2_000; n++) {
      const items = Array.from({ length: 1 + random(6) }, (_, i) => {
        const quantity = (1 + random(50_000)) / 1000;
        const unitPrice = random(200_000);
        const discount = random(Math.round(quantity * unitPrice) + 1);
        const id = `01980000-0000-7000-8000-${String(i).padStart(12, "0")}`;
        return { id, source: "free_text", productId: null, description: "Item", quantity, unitPrice, discount };
      });
      const beforeDiscount = computeSaleNoteTotals(items).total;
      const totals = computeSaleNoteTotals(items, random(beforeDiscount + 1));
      const payment = { id: sale.data.payments[0].id, amount: totals.total, reference: null };
      saleNoteInputSchema.parse({
        id: sale.data.saleNoteId,
        storeId: "store",
        registerId: "register",
        series: "NV01",
        number: 1,
        sellerId: "seller",
        items,
        payments: [{ ...payment, paymentMethodId: "cash" }],
        discount: totals.noteDiscount,
        issuedAt: sale.data.issuedAt,
      });
      parseMessage(
        withData(sale, {
          items: items.map((item) => ({ ...item, total: lineTotal(item) })),
          subtotal: totals.subtotal,
          itemsDiscount: totals.itemsDiscount,
          discount: totals.noteDiscount,
          total: totals.total,
          payments: [{ ...payment, kind: "cash", methodName: "Efectivo" }],
        }),
      );
    }
  });

  it("tells apart a line of another catalog source, which nobody can link later", () => {
    const [item] = samples.saleWithoutDocument.data.items;
    expect(samples.saleWithoutDocument.data.items.map((line) => line.source)).toEqual(["erp", "other"]);
    for (const wrong of [
      { ...item, productId: null },
      { ...item, source: "other" },
    ]) {
      const items = [wrong, ...samples.saleWithoutDocument.data.items.slice(1)];
      expect(failure(withData(samples.saleWithoutDocument, { items })).message).toContain("items.0.productId");
    }
    expect(failure(withData(samples.itemLinked, { source: "none" })).message).toContain("productId");
  });

  it("knows every kind of payment method", () => {
    expect(salePaymentSchema.shape.kind.options).toEqual(paymentMethodKindSchema.options);
  });

  it.each([
    ["total", { total: 29_900 }],
    ["subtotal", { subtotal: 31_010 }],
    ["itemsDiscount", { itemsDiscount: 0 }],
    ["payments", { payments: [] }],
    ["items.0.total", { items: [{ ...sale.data.items[0], total: 1 }, ...sale.data.items.slice(1)] }],
    ["items.0.unitPrice", { items: [{ ...sale.data.items[0], unitPrice: 259.9 }, ...sale.data.items.slice(1)] }],
  ])("rejects a wrong %s", (path, change) => {
    const error = failure(withData(sale, change));
    expect(error.code).toBe("invalid_data");
    expect(error.message).toContain(`${path}:`);
  });

  it("accepts names of any length, as TicketYa does", () => {
    expect(() => parseMessage(withData(sale, { seller: { id: "s", name: "a".repeat(1000) } }))).not.toThrow();
  });

  it("accepts a wrong RUC, so the sale reaches the ERP's review instead of being lost", () => {
    const customer = { docType: "ruc", docNumber: "123", name: null };
    expect(parseMessage(withData(sale, { customer })).data).toMatchObject({ customer });
  });

  it("does not repeat personal data in errors", () => {
    const customer = { docType: "ruc", docNumber: "20000000001-is-far-too-long", name: "Empresa de Prueba" };
    const { message } = failure(withData(sale, { customer }));
    expect(message).toContain("customer.docNumber");
    expect(message).not.toMatch(/20000000001|Empresa/);
  });
});

describe("document status", () => {
  const document = status.data.document;

  it.each([
    ["accepted without a number", { document: { ...document, series: null, number: null } }],
    ["a series without a number", { document: { ...document, state: "pending", number: null } }],
    ["rejected without a reason", { document: { ...document, state: "rejected" } }],
    ["voided while the sale is not", { document: { ...document, state: "voided" } }],
    ["cancelled while the sale is not", { document: { ...document, state: "cancelled" } }],
    ["a rejected void without a reason", { void: { requestId: null, state: "rejected", reason: null } }],
    [
      "a void sale whose credit note is only partial",
      {
        void: { requestId: null, state: "accepted", reason: null },
        creditNotes: [{ ...samples.documentVoidedByCreditNote.data.creditNotes[0], amount: 29_898 }],
      },
    ],
    [
      "a void sale whose document SUNAT can still accept",
      { document: { ...document, state: "pending" }, void: { requestId: null, state: "accepted", reason: null } },
    ],
    [
      "an accepted credit note without a number",
      { creditNotes: [{ ...samples.documentVoidedByCreditNote.data.creditNotes[0], series: null, number: null }] },
    ],
    ["a public PDF link", { document: { ...document, pdfPath: "https://files.example/1.pdf" } }],
    ["a PDF path to another host", { document: { ...document, pdfPath: "//files.example/1.pdf" } }],
    ["a PDF path with a backslash", { document: { ...document, pdfPath: "/\\files.example/1.pdf" } }],
    ["a PDF path that climbs", { document: { ...document, pdfPath: "/v1/../admin" } }],
    [
      "a void sale whose document is still valid",
      { void: { requestId: null, state: "accepted", reason: null }, creditNotes: [] },
    ],
  ])("rejects %s", (_name, change) => {
    expect(failure(withData(status, change)).code).toBe("invalid_data");
  });

  it("allows a partial credit note, which does not void the sale", () => {
    const creditNotes = [{ ...samples.documentVoidedByCreditNote.data.creditNotes[0], amount: 100 }];
    expect(() => parseMessage(withData(status, { creditNotes }))).not.toThrow();
  });

  it("cuts a reason that is too long instead of losing the message", () => {
    const rejected = { ...document, state: "rejected", reason: "x".repeat(1200) };
    expect(parseMessage(withData(status, { document: rejected })).data).toMatchObject({
      document: { reason: "x".repeat(1000) },
    });
  });

  it("allows a document that has no number yet", () => {
    const pending = { ...document, state: "pending", series: null, number: null, pdfPath: null, qrText: null };
    expect(() => parseMessage(withData(status, { document: pending }))).not.toThrow();
  });
});

describe("queue size", () => {
  it("tells apart a sale that does not fit in a queue message", () => {
    expect(fitsInQueue(sale)).toBe(true);
    const line = { ...sale.data.items[2], description: "ñ".repeat(300), quantity: 1, unitPrice: 0, total: 0 };
    const big = withData(samples.saleWithoutDocument, {
      items: Array.from({ length: 500 }, () => line),
      subtotal: 0,
      total: 0,
      payments: [],
    });
    expect(fitsInQueue(parseMessage(big))).toBe(false);
  });
});
