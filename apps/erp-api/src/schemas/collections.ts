import { isoDateTimeSchema, limaDateSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";
import { cleanText, daySchema } from "./fields";
import { amountSchema, CURRENCIES, collectionMethodSchema, SALES_DOCUMENT_TYPES } from "./sales-documents";

const uuid = z.uuid().toLowerCase();
const MAX_DOCUMENTS = 100;

export const recordCollectionRequestSchema = z.strictObject({
  customerId: uuid,
  method: collectionMethodSchema,
  /** Number of the operation, the check or the retention receipt, and the bank. */
  reference: cleanText(100).optional(),
  /** Day in Lima when the money came in. Today by default. */
  receivedDate: daySchema.optional(),
  /** Of one branch and in one currency. The amounts are in it, as text: `"12.50"`. */
  documents: z
    .array(z.strictObject({ documentId: uuid, amount: amountSchema }))
    .min(1)
    .max(MAX_DOCUMENTS)
    .refine((rows) => new Set(rows.map(({ documentId }) => documentId)).size === rows.length),
});
export type RecordCollectionRequest = z.infer<typeof recordCollectionRequestSchema>;

export const collectionSummarySchema = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  branchName: z.string(),
  customer: z.object({ id: z.uuid(), name: z.string(), docNumber: z.string() }),
  currency: z.enum(CURRENCIES),
  method: collectionMethodSchema,
  reference: z.string().nullable(),
  receivedDate: limaDateSchema,
  total: z.string(),
  createdAt: isoDateTimeSchema,
  /** With a date, it no longer counts. */
  voidedAt: isoDateTimeSchema.nullable(),
  voidReason: z.string().nullable(),
});
export type CollectionSummary = z.infer<typeof collectionSummarySchema>;

export const collectionSchema = collectionSummarySchema.extend({
  documents: z.array(
    z.object({
      id: z.uuid(),
      type: z.enum(SALES_DOCUMENT_TYPES),
      series: z.string(),
      number: z.number(),
      /** What this collection paid of it. */
      amount: z.string(),
      /** What it still owes today, after everything. */
      balance: z.string(),
    }),
  ),
});
export type Collection = z.infer<typeof collectionSchema>;
export const collectionResponseSchema = z.object({ collection: collectionSchema });
export type CollectionResponse = z.infer<typeof collectionResponseSchema>;

export const collectionListQuerySchema = pageQuerySchema
  .extend({
    branchId: uuid.optional(),
    customerId: uuid.optional(),
    method: collectionMethodSchema.optional(),
    status: z.enum(["active", "voided", "all"]).default("all"),
    /** Days when the money came in, both included. */
    from: daySchema.optional(),
    to: daySchema.optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, { path: ["to"] });
export type CollectionListQuery = z.infer<typeof collectionListQuerySchema>;
export const collectionsResponseSchema = pageInfoSchema.extend({ collections: z.array(collectionSummarySchema) });
export type CollectionsResponse = z.infer<typeof collectionsResponseSchema>;
