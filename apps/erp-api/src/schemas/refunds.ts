import {
  isoDateTimeSchema,
  limaDateSchema,
  pageInfoSchema,
  pageQuerySchema,
  paymentMethodKindSchema,
} from "@ticketya/shared";
import { z } from "zod";
import { cleanText, daySchema } from "./fields";
import { ALL_DOCUMENT_TYPES, amountSchema, CURRENCIES } from "./sales-documents";

const uuid = z.uuid().toLowerCase();
const placeQuerySchema = pageQuerySchema.extend({ branchId: uuid.optional(), customerId: uuid.optional() });

const documentSchema = z.object({
  id: z.uuid(),
  type: z.enum(ALL_DOCUMENT_TYPES),
  series: z.string(),
  number: z.number(),
});
/** What the money is given back for. */
const creditSchema = z.object({
  creditId: z.uuid(),
  branchId: z.uuid(),
  branchName: z.string(),
  /** Null for a cash sale to someone who did not identify themselves. */
  customer: z.object({ id: z.uuid(), name: z.string(), docNumber: z.string() }).nullable(),
  sale: documentSchema,
  /** The credit note that SUNAT accepted. Null when the whole sale was undone. */
  creditNote: documentSchema.nullable(),
  currency: z.enum(CURRENCIES),
});

export const pendingRefundSchema = creditSchema.extend({
  /** Of the credit note, or of the sale if it was undone. */
  date: limaDateSchema,
  /** No refund can be dated before. */
  soldDate: limaDateSchema,
  /** Money of the customer: all of it, what was given back, and the rest. */
  toReturn: z.string(),
  returned: z.string(),
  pending: z.string(),
});
export type PendingRefund = z.infer<typeof pendingRefundSchema>;

/** `creditId`: what is left of one, or nothing. */
export const pendingRefundQuerySchema = placeQuerySchema.extend({ creditId: uuid.optional() });
export type PendingRefundQuery = z.infer<typeof pendingRefundQuerySchema>;
export const pendingRefundsResponseSchema = pageInfoSchema.extend({ pending: z.array(pendingRefundSchema) });
export type PendingRefundsResponse = z.infer<typeof pendingRefundsResponseSchema>;

export const recordRefundRequestSchema = z.strictObject({
  creditId: uuid,
  /** In the currency of the document, as text: `"12.50"`. */
  amount: amountSchema,
  method: paymentMethodKindSchema,
  reference: cleanText(100).optional(),
  /** Day in Lima when the money went out. Today by default. */
  refundedDate: daySchema.optional(),
});
export type RecordRefundRequest = z.infer<typeof recordRefundRequestSchema>;

export const refundSchema = creditSchema.extend({
  id: z.uuid(),
  amount: z.string(),
  method: paymentMethodKindSchema,
  reference: z.string().nullable(),
  refundedDate: limaDateSchema,
  createdAt: isoDateTimeSchema,
  /** With a date, it no longer counts. */
  voidedAt: isoDateTimeSchema.nullable(),
  voidReason: z.string().nullable(),
});
export type Refund = z.infer<typeof refundSchema>;
export const refundResponseSchema = z.object({ refund: refundSchema });
export type RefundResponse = z.infer<typeof refundResponseSchema>;

export const refundListQuerySchema = placeQuerySchema
  .extend({
    status: z.enum(["active", "voided", "all"]).default("all"),
    /** Days when the money went out, both included. */
    from: daySchema.optional(),
    to: daySchema.optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, { path: ["to"] });
export type RefundListQuery = z.infer<typeof refundListQuerySchema>;
export const refundsResponseSchema = pageInfoSchema.extend({ refunds: z.array(refundSchema) });
export type RefundsResponse = z.infer<typeof refundsResponseSchema>;
