import { limaDateSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";
import { currencySchema, purchaseSummarySchema } from "./purchases";

export const payableListQuerySchema = pageQuerySchema.extend({
  branchId: z.uuid().toLowerCase().optional(),
  supplierId: z.uuid().toLowerCase().optional(),
  currency: currencySchema.optional(),
  /** `open` still has a balance. */
  status: z.enum(["open", "settled", "all"]).default("open"),
  /** Due that Lima day or before. */
  dueTo: limaDateSchema.refine((day) => day >= "2000" && day < "2200").optional(),
});
export type PayableListQuery = z.infer<typeof payableListQuerySchema>;

/** Amounts are text, in `currency`. */
export const payableSchema = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  supplier: z.object({ id: z.uuid(), name: z.string(), docNumber: z.string() }),
  purchase: purchaseSummarySchema.pick({ id: true, documentType: true, series: true, number: true, issueDate: true }),
  currency: currencySchema,
  dueDate: limaDateSchema,
  /** The total of the purchase. */
  amount: z.string(),
  /** What is still owed. Below zero, the supplier owes it. */
  balance: z.string(),
});
export const payablesResponseSchema = pageInfoSchema.extend({ payables: z.array(payableSchema) });
export type PayablesResponse = z.infer<typeof payablesResponseSchema>;
