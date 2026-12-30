import { limaDateSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";
import { daySchema } from "./fields";
import { ALL_DOCUMENT_TYPES, CURRENCIES, collectionMethodSchema } from "./sales-documents";

const uuid = z.uuid().toLowerCase();
const customerSchema = z.object({ id: z.uuid(), name: z.string(), docNumber: z.string() });
/** The longest period of a statement, so that its answer has a limit. */
export const MAX_STATEMENT_DAYS = 366;

export const statementQuerySchema = z.object({
  customerId: uuid,
  branchId: uuid.optional(),
  /** Lima days, both included. By default, the last 90 until today. */
  from: daySchema.optional(),
  to: daySchema.optional(),
});
export type StatementQuery = z.infer<typeof statementQuerySchema>;

/**
 * `credit`: a credit note that SUNAT accepted, or a sale that was undone. Only what it took off the debt: what
 * was already paid is money to give back, and no debt. Voided collections are left out: they were a
 * mistake, and `/collections` has them.
 */
export const STATEMENT_KINDS = ["sale", "collection", "credit"] as const;
const documentSchema = z.object({ type: z.enum(ALL_DOCUMENT_TYPES), series: z.string(), number: z.number() });

export const statementEntrySchema = z.object({
  kind: z.enum(STATEMENT_KINDS),
  /** Of the document or the collection. An undone sale has the same in its two entries. */
  id: z.uuid(),
  /** When it was sold, the money came in, or SUNAT accepted the credit note. */
  date: limaDateSchema,
  /** The sale, the credit note, or what the collection paid. */
  documents: z.array(documentSchema),
  /** Only of a sale. */
  dueDate: limaDateSchema.nullable(),
  /** Only of a sale: with several, `dueDate` is that of the last one. */
  instalments: z.number().int().positive().nullable(),
  /** Only of a collection. */
  method: collectionMethodSchema.nullable(),
  reference: z.string().nullable(),
  /** Below zero when it lowers the debt. */
  amount: z.string(),
  /** What was owed after it. */
  balance: z.string(),
});

export const statementResponseSchema = z.object({
  customer: customerSchema,
  from: limaDateSchema,
  to: limaDateSchema,
  /** Only the currencies with something to show. */
  accounts: z.array(
    z.object({
      currency: z.enum(CURRENCIES),
      /** Owed before `from`. */
      opening: z.string(),
      /** Sales on credit of the period. */
      charged: z.string(),
      /** Collected in the period. */
      collected: z.string(),
      /** Taken off by credit notes and undone sales. */
      credited: z.string(),
      /** `opening + charged - collected - credited`. */
      closing: z.string(),
      entries: z.array(statementEntrySchema),
    }),
  ),
});
export type StatementResponse = z.infer<typeof statementResponseSchema>;

export const agingQuerySchema = pageQuerySchema.extend({
  branchId: uuid.optional(),
  customerId: uuid.optional(),
  currency: z.enum(CURRENCIES).optional(),
  /** `overdue`: only who has something past due. */
  status: z.enum(["overdue", "all"]).default("all"),
});
export type AgingQuery = z.infer<typeof agingQuerySchema>;

/** What is owed today, by the days since it was due. A payment settles the first instalments first. */
const agingSchema = z.object({
  notDue: z.string(),
  days1to30: z.string(),
  days31to60: z.string(),
  days61to90: z.string(),
  over90: z.string(),
  overdue: z.string(),
  total: z.string(),
});
export const agingResponseSchema = pageInfoSchema.extend({
  today: limaDateSchema,
  /** Of every page, one for each currency. */
  totals: z.array(agingSchema.extend({ currency: z.enum(CURRENCIES) })),
  /** One for each customer and currency, who has owed for longer first. */
  debtors: z.array(
    agingSchema.extend({
      customer: customerSchema,
      currency: z.enum(CURRENCIES),
      /** The first day that something not paid yet was, or will be, due. */
      oldestDueDate: limaDateSchema,
    }),
  ),
});
export type AgingResponse = z.infer<typeof agingResponseSchema>;
