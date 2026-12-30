import { isoDateTimeSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";
import { shortageSchema } from "./stock-transfers";

const uuid = z.uuid().toLowerCase();

export const createAdjustmentRequestSchema = z.strictObject({
  warehouseId: uuid,
  /** Why: what broke, what was found… */
  reason: z.string().trim().min(1).max(500),
  lines: z
    .array(
      z.strictObject({
        productId: uuid,
        /** What it adds or, with a minus, what it takes away. In the unit of the product. */
        quantity: z
          .string()
          .regex(/^-?\d{1,10}(\.\d{1,4})?$/)
          .refine((value) => Number(value) !== 0),
      }),
    )
    .min(1)
    .max(500)
    .refine((lines) => new Set(lines.map((line) => line.productId)).size === lines.length),
});
export type CreateAdjustmentRequest = z.infer<typeof createAdjustmentRequestSchema>;

export const adjustmentListQuerySchema = pageQuerySchema.extend({ branchId: uuid.optional() });
export type AdjustmentListQuery = z.infer<typeof adjustmentListQuerySchema>;

export const adjustmentSchema = z.object({
  id: z.uuid(),
  number: z.number().int(),
  branchId: z.uuid(),
  warehouse: z.object({ id: z.uuid(), name: z.string() }),
  reason: z.string(),
  createdAt: isoDateTimeSchema,
  /** User id in TicketYa. */
  createdBy: z.string(),
});
export type Adjustment = z.infer<typeof adjustmentSchema>;

export const adjustmentDetailSchema = adjustmentSchema.extend({
  lines: z.array(
    z.object({
      id: z.uuid(),
      /** As they were named then. */
      product: z.object({ id: z.uuid(), code: z.string(), name: z.string(), unit: z.string() }),
      quantity: z.string(),
    }),
  ),
});
export type AdjustmentDetail = z.infer<typeof adjustmentDetailSchema>;

export const adjustmentResponseSchema = z.object({ adjustment: adjustmentDetailSchema });
export type AdjustmentResponse = z.infer<typeof adjustmentResponseSchema>;
export const createAdjustmentResponseSchema = adjustmentResponseSchema.extend({ shortages: z.array(shortageSchema) });
export type CreateAdjustmentResponse = z.infer<typeof createAdjustmentResponseSchema>;
export const adjustmentsResponseSchema = pageInfoSchema.extend({ adjustments: z.array(adjustmentSchema) });
export type AdjustmentsResponse = z.infer<typeof adjustmentsResponseSchema>;
