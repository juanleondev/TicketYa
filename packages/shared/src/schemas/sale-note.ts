import { z } from "zod";
import { computeSaleNoteTotals } from "../sale-note";
import { requestedDocumentSchema } from "./common";

const cents = z.number().int().nonnegative();

export const customerDocTypeSchema = z.enum(["dni", "ruc", "ce", "passport"]);

export const saleNoteCustomerSchema = z.object({
  docType: customerDocTypeSchema.nullish(),
  docNumber: z.string().max(20).nullish(),
  name: z.string().max(200).nullish(),
});

export const saleNoteItemInputSchema = z
  .object({
    id: z.uuid(),
    /** Null for free-text items typed by the seller. */
    productId: z.string().nullable(),
    description: z.string().trim().min(1).max(300),
    quantity: z.number().positive().multipleOf(0.001),
    unitPrice: cents,
    discount: cents.default(0),
  })
  .refine((item) => item.discount <= Math.round(item.quantity * item.unitPrice), {
    message: "Item discount cannot exceed the line amount",
    path: ["discount"],
  });
export type SaleNoteItemInput = z.infer<typeof saleNoteItemInputSchema>;

export const saleNotePaymentInputSchema = z.object({
  id: z.uuid(),
  paymentMethodId: z.string().min(1),
  amount: cents,
  /** Operation number for Yape/Plin/card, if the seller recorded it. */
  reference: z.string().max(64).nullish(),
  /** Photo of the payment proof (`PUT /pos/vouchers/:id`), uploaded before or after the note. */
  voucherId: z.uuid().nullish(),
});
export type SaleNotePaymentInput = z.infer<typeof saleNotePaymentInputSchema>;

export const saleNoteInputSchema = z
  .object({
    id: z.uuid(),
    storeId: z.string().min(1),
    registerId: z.string().min(1),
    series: z.string().regex(/^[A-Z0-9]{2,8}$/),
    number: z.number().int().positive(),
    sellerId: z.string().min(1),
    customer: saleNoteCustomerSchema.nullish(),
    /**
     * Boleta or factura the customer asked for. Missing in registers that have not updated. A wrong
     * customer for it is not rejected: the sale already happened, so the ERP puts it in review.
     */
    requestedDocument: requestedDocumentSchema.nullish(),
    items: z.array(saleNoteItemInputSchema).min(1).max(500),
    payments: z.array(saleNotePaymentInputSchema).max(10),
    discount: cents.default(0),
    /** Cash handed over by the customer; only used to print the change. */
    tendered: cents.nullish(),
    note: z.string().max(500).nullish(),
    issuedAt: z.iso.datetime({ offset: true }),
  })
  .superRefine((note, ctx) => {
    const { total } = computeSaleNoteTotals(note.items, note.discount);
    if (total < 0) {
      ctx.addIssue({ code: "custom", message: "Total cannot be negative", path: ["discount"] });
      return;
    }
    // Always checked: a note with a total but no payments cannot be reconciled.
    const paid = note.payments.reduce((sum, p) => sum + p.amount, 0);
    if (paid !== total) {
      ctx.addIssue({
        code: "custom",
        message: `Payments (${paid}) must add up to the total (${total})`,
        path: ["payments"],
      });
    }
  });
export type SaleNoteInput = z.infer<typeof saleNoteInputSchema>;
