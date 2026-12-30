import { limaDateSchema } from "@ticketya/shared";
import { z } from "zod";

export const createIgvRateRequestSchema = z.object({
  /** First day it applies, today or later. */
  validFrom: limaDateSchema,
  /** `"18"` or `"10.50"`, in percent. */
  percentage: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/),
});
export type CreateIgvRateRequest = z.infer<typeof createIgvRateRequestSchema>;

export const igvRateSchema = z.object({ id: z.uuid(), validFrom: limaDateSchema, percentage: z.string() });
export const igvRateResponseSchema = z.object({ rate: igvRateSchema });
export type IgvRateResponse = z.infer<typeof igvRateResponseSchema>;
export const igvRatesResponseSchema = z.object({
  /** The one that applies today. */
  current: igvRateSchema.nullable(),
  /** Latest first, future ones included. */
  rates: z.array(igvRateSchema),
});
export type IgvRatesResponse = z.infer<typeof igvRatesResponseSchema>;
