import { decimal } from "@ticketya/erp-db/decimal";
import { limaDateSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";

/** Soles per dollar, as text: `"3.752"`. The limits of TicketYa, which catch a misplaced point. */
export const exchangeRateValueSchema = z
  .string()
  // Aborts, because `decimal` throws on what is not a number.
  .regex(/^\d{1,2}(\.\d{1,3})?$/, { abort: true })
  .refine((value) => decimal(value).gte("1") && decimal(value).lte("20"));

export const saveExchangeRateRequestSchema = z
  .object({
    buy: exchangeRateValueSchema,
    sell: exchangeRateValueSchema,
    /** The rate the user saw for that day, or null for none. With another one in its place, a 409. */
    replaces: z.object({ buy: exchangeRateValueSchema, sell: exchangeRateValueSchema }).nullable().optional(),
  })
  .refine(({ buy, sell }) => decimal(sell).gte(decimal(buy)), { path: ["sell"] });
export type SaveExchangeRateRequest = z.infer<typeof saveExchangeRateRequestSchema>;

export const listExchangeRatesQuerySchema = pageQuerySchema.extend({
  from: limaDateSchema.optional(),
  to: limaDateSchema.optional(),
});
export type ListExchangeRatesQuery = z.infer<typeof listExchangeRatesQuerySchema>;

export const exchangeRateSchema = z.object({
  date: limaDateSchema,
  buy: z.string(),
  sell: z.string(),
  source: z.enum(["sunat", "manual"]),
  /** User who typed it; null when it was loaded. */
  enteredBy: z.string().nullable(),
});
export type ExchangeRate = z.infer<typeof exchangeRateSchema>;

export const exchangeRateResponseSchema = z.object({ rate: exchangeRateSchema });
export type ExchangeRateResponse = z.infer<typeof exchangeRateResponseSchema>;

/** The rate for a day: its own, or the last one published before it, and then `notice` says so. */
export const rateForDateResponseSchema = exchangeRateResponseSchema.extend({ notice: z.string().nullable() });
export type RateForDateResponse = z.infer<typeof rateForDateResponseSchema>;

export const listExchangeRatesResponseSchema = pageInfoSchema.extend({ rates: z.array(exchangeRateSchema) });
export type ListExchangeRatesResponse = z.infer<typeof listExchangeRatesResponseSchema>;
