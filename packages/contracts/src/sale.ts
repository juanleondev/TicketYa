/** Sales, from TicketYa to the ERP. */
import { z } from "zod";
import { centsSchema, documentTypeSchema, namedRefSchema, timestampSchema } from "./fields";

/**
 * As the seller typed it. A wrong RUC or a missing name is **not** rejected
 * here: the sale already happened, so the ERP must receive it and put it in review.
 */
export const saleCustomerSchema = z.object({
  docType: z.enum(["dni", "ruc", "ce", "passport"]).nullable(),
  docNumber: z.string().max(20).nullable(),
  name: z.string().max(200).nullable(),
});

export const saleItemSchema = z.object({
  /** `sale_note_item.id`; `sale_note.item_linked` refers to it. */
  id: z.uuid(),
  /**
   * - `erp`: a product of the ERP, in `productId`.
   * - `free_text`: typed by the seller. It may be linked later.
   * - `other`: a product of another catalog source. It can never be linked in
   *   TicketYa, so the ERP puts it in review.
   */
  source: z.enum(["erp", "free_text", "other"]),
  /**
   * ERP product id, only with source `erp`. It is what the seller chose: a later
   * link travels in `sale_note.item_linked` only, or the stock would move twice.
   */
  productId: z.uuid().nullable(),
  description: z.string().min(1).max(300),
  /** At most 3 decimals. */
  quantity: z.number().positive().multipleOf(0.001),
  unitPrice: centsSchema,
  /** Discount of the whole line, not per unit. */
  discount: centsSchema,
  /** `round(quantity * unitPrice) - discount`, as charged. */
  total: centsSchema,
});
export type SaleItem = z.infer<typeof saleItemSchema>;

export const salePaymentSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["cash", "wallet", "card", "transfer", "other"]),
  /** Name of the method at the store, e.g. "Yape". */
  methodName: z.string(),
  amount: centsSchema,
  /** Operation number, if the seller recorded it. */
  reference: z.string().max(64).nullable(),
});
export type SalePayment = z.infer<typeof salePaymentSchema>;

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/**
 * `sale_note.issued` v1. Amounts are what the customer paid, in céntimos of
 * PEN: the receiver uses them as they come and never rounds a line again.
 */
export const saleIssuedV1Schema = z
  .object({
    saleNoteId: z.uuid(),
    series: z.string().regex(/^[A-Z0-9]{2,8}$/),
    number: z.number().int().positive(),
    /** TicketYa store; the ERP finds the branch linked to it. */
    store: namedRefSchema,
    register: namedRefSchema,
    seller: namedRefSchema,
    customer: saleCustomerSchema.nullable(),
    /** Null when the customer took only the sale note. */
    requestedDocument: documentTypeSchema.nullable(),
    currency: z.literal("PEN"),
    /** Whether the prices below already include IGV (`tenant_settings.prices_include_igv`). */
    pricesIncludeIgv: z.boolean(),
    /** In the order of the sale note. */
    items: z.array(saleItemSchema).min(1).max(500),
    /** Sum of the lines before any discount. */
    subtotal: centsSchema,
    /** Sum of the line discounts. */
    itemsDiscount: centsSchema,
    /** Discount on the whole sale, on top of `itemsDiscount`. */
    discount: centsSchema,
    /** `subtotal - itemsDiscount - discount`. */
    total: centsSchema,
    /** Add up to `total`. Empty only when `total` is 0. */
    payments: z.array(salePaymentSchema).max(10),
    note: z.string().max(500).nullable(),
    /** Clock of the register when it was sold; can be days before `receivedAt`. */
    issuedAt: timestampSchema,
    /** Clock of the TicketYa server when the register sent it. */
    receivedAt: timestampSchema,
  })
  .superRefine((sale, ctx) => {
    const check = (path: string, actual: number, expected: number) => {
      if (actual !== expected) {
        ctx.addIssue({ code: "custom", path: [path], message: `Is ${actual} but its parts add up to ${expected}` });
      }
    };
    sale.items.forEach((item, index) => {
      if ((item.source === "erp") !== (item.productId !== null)) {
        ctx.addIssue({ code: "custom", path: ["items", index, "productId"], message: "Goes only with source erp" });
      }
      const expected = Math.round(item.quantity * item.unitPrice) - item.discount;
      if (item.total !== expected) {
        ctx.addIssue({
          code: "custom",
          path: ["items", index, "total"],
          message: `Is ${item.total} but its parts add up to ${expected}`,
        });
      }
    });
    check("itemsDiscount", sale.itemsDiscount, sum(sale.items.map((item) => item.discount)));
    check("subtotal", sale.subtotal, sum(sale.items.map((item) => item.total + item.discount)));
    check("total", sale.total, sale.subtotal - sale.itemsDiscount - sale.discount);
    check("payments", sum(sale.payments.map((payment) => payment.amount)), sale.total);
  });
export type SaleIssuedV1 = z.infer<typeof saleIssuedV1Schema>;

/**
 * `sale_note.voided` v1. It can arrive before its sale. The ERP answers with
 * `document.status`: `void.requestId` is the id of this message.
 */
export const saleVoidedV1Schema = z.object({
  saleNoteId: z.uuid(),
  series: z.string().regex(/^[A-Z0-9]{2,8}$/),
  number: z.number().int().positive(),
  /** The sale's own store, so a void that arrives first can be shown in its branch. */
  store: namedRefSchema,
  reason: z.string().min(1).max(500),
  /**
   * False when the sale was never sent because it is from before the ERP: the
   * ERP then voids the document it issued for it, without waiting for the sale.
   */
  saleWasSent: z.boolean(),
  voidedBy: namedRefSchema.nullable(),
  voidedAt: timestampSchema,
});
export type SaleVoidedV1 = z.infer<typeof saleVoidedV1Schema>;

/**
 * `sale_note.item_linked` v1: an admin linked a free-text item to a product, or
 * changed or removed that link. The newest `linkedAt` of an item wins, and the
 * ERP reverses the stock movement of the previous link.
 */
export const saleItemLinkedV1Schema = z
  .object({
    saleNoteId: z.uuid(),
    /** The sale's own store, as in `sale_note.voided`. */
    store: namedRefSchema,
    itemId: z.uuid(),
    /** `none`: confirmed without a product. `other`: linked to a product the ERP does not have. */
    source: z.enum(["erp", "none", "other"]),
    /** ERP product id, only with source `erp`. */
    productId: z.uuid().nullable(),
    linkedAt: timestampSchema,
  })
  .refine((link) => (link.source === "erp") === (link.productId !== null), {
    path: ["productId"],
    message: "Goes only with source erp",
  });
export type SaleItemLinkedV1 = z.infer<typeof saleItemLinkedV1Schema>;
