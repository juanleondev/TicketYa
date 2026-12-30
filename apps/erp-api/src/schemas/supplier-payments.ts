import { isoDateTimeSchema, limaDateSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";
import { daySchema } from "./fields";
import { currencySchema, purchaseSummarySchema, supplierPaymentWaySchema, typedDaySchema } from "./purchases";
import { amountSchema } from "./sales-documents";

const uuid = z.uuid().toLowerCase();
const MAX_PURCHASES = 100;

export const recordSupplierPaymentRequestSchema = supplierPaymentWaySchema.extend({
  supplierId: uuid,
  /** Day in Lima when the money went out. Today by default. It may be before the purchase: an advance. */
  paidDate: typedDaySchema.optional(),
  /** Of one branch and in one currency. The amounts are in it, as text: `"12.50"`. */
  purchases: z
    .array(z.strictObject({ purchaseId: uuid, amount: amountSchema }))
    .min(1)
    .max(MAX_PURCHASES)
    .refine((rows) => new Set(rows.map(({ purchaseId }) => purchaseId)).size === rows.length),
});
export type RecordSupplierPaymentRequest = z.infer<typeof recordSupplierPaymentRequestSchema>;

export const supplierPaymentSummarySchema = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  supplier: z.object({ id: z.uuid(), name: z.string(), docNumber: z.string() }),
  currency: currencySchema,
  method: supplierPaymentWaySchema.shape.method,
  reference: z.string().nullable(),
  paidDate: limaDateSchema,
  total: z.string(),
  createdAt: isoDateTimeSchema,
  /** With a date, it no longer counts. */
  voidedAt: isoDateTimeSchema.nullable(),
  voidReason: z.string().nullable(),
});
export type SupplierPaymentSummary = z.infer<typeof supplierPaymentSummarySchema>;

export const supplierPaymentSchema = supplierPaymentSummarySchema.extend({
  purchases: z.array(
    purchaseSummarySchema.pick({ id: true, documentType: true, series: true, number: true }).extend({
      /** What this payment paid of it. */
      amount: z.string(),
      /** What is still owed for it today, after everything. Below zero, the supplier owes it. */
      balance: z.string(),
    }),
  ),
});
export type SupplierPayment = z.infer<typeof supplierPaymentSchema>;
export const supplierPaymentResponseSchema = z.object({ payment: supplierPaymentSchema });
export type SupplierPaymentResponse = z.infer<typeof supplierPaymentResponseSchema>;

export const supplierPaymentListQuerySchema = pageQuerySchema
  .extend({
    branchId: uuid.optional(),
    supplierId: uuid.optional(),
    method: supplierPaymentWaySchema.shape.method.optional(),
    status: z.enum(["active", "voided", "all"]).default("all"),
    /** Days when the money went out, both included. */
    from: daySchema.optional(),
    to: daySchema.optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, { path: ["to"] });
export type SupplierPaymentListQuery = z.infer<typeof supplierPaymentListQuerySchema>;
export const supplierPaymentsResponseSchema = pageInfoSchema.extend({
  payments: z.array(supplierPaymentSummarySchema),
});
export type SupplierPaymentsResponse = z.infer<typeof supplierPaymentsResponseSchema>;
