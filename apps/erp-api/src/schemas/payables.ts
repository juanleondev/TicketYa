import { limaDateSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";
import { daySchema } from "./fields";
import { currencySchema, purchaseSummarySchema } from "./purchases";

export const payableListQuerySchema = pageQuerySchema.extend({
  branchId: z.uuid().toLowerCase().optional(),
  supplierId: z.uuid().toLowerCase().optional(),
  currency: currencySchema.optional(),
  /** `open` still has a balance; `overdue` is what we owe since before today. */
  status: z.enum(["open", "overdue", "settled", "all"]).default("open"),
  /** Due that Lima day or before. */
  dueTo: daySchema.optional(),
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
export const payablesResponseSchema = pageInfoSchema.extend({
  payables: z.array(payableSchema),
  /** Of everything the filters find, not only of this page. Soles and dollars never mix. */
  totals: z.array(
    z.object({
      currency: currencySchema,
      /** What is still owed, less what a supplier owes back. */
      balance: z.string(),
      /** Due before `today` and still owed. */
      overdue: z.string(),
    }),
  ),
  /** The day of the server, in Lima. */
  today: limaDateSchema,
});
export type PayablesResponse = z.infer<typeof payablesResponseSchema>;
