import { isoDateTimeSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";
import { optionalText } from "./fields";
import { quantitySchema } from "./stock-transfers";

const uuid = z.uuid().toLowerCase();
export const COUNT_STATUSES = ["open", "applied", "cancelled"] as const;

export const startCountRequestSchema = z.strictObject({
  warehouseId: uuid,
  /** Only the products of that family. Without it, all of them. */
  familyId: uuid.nullable().optional(),
  note: optionalText(500).optional(),
});
export type StartCountRequest = z.infer<typeof startCountRequestSchema>;

export const saveCountLinesRequestSchema = z.strictObject({
  lines: z
    .array(
      z.strictObject({
        productId: uuid,
        /** What there is, `"0"` included. Null: not counted after all. */
        quantity: quantitySchema.nullable(),
        /** When it was counted, if it was typed later: for example, from paper. By default, now. */
        countedAt: isoDateTimeSchema.optional(),
      }),
    )
    .min(1)
    .max(500)
    .refine((lines) => new Set(lines.map((line) => line.productId)).size === lines.length),
});
export type SaveCountLinesRequest = z.infer<typeof saveCountLinesRequestSchema>;

export const cancelCountRequestSchema = z.strictObject({ reason: z.string().trim().min(1).max(500) });
export type CancelCountRequest = z.infer<typeof cancelCountRequestSchema>;

export const countListQuerySchema = pageQuerySchema.extend({
  branchId: uuid.optional(),
  status: z.enum(COUNT_STATUSES).optional(),
});
export type CountListQuery = z.infer<typeof countListQuerySchema>;

export const countLinesQuerySchema = pageQuerySchema.extend({
  q: z.string().trim().max(100).optional(),
  /** `pending`: nobody counted it yet, only while it is open. `different`: counted, and not what was expected. */
  state: z.enum(["pending", "counted", "different"]).optional(),
});
export type CountLinesQuery = z.infer<typeof countLinesQuerySchema>;

export const countSchema = z.object({
  id: z.uuid(),
  number: z.number().int(),
  status: z.enum(COUNT_STATUSES),
  branchId: z.uuid(),
  warehouse: z.object({ id: z.uuid(), name: z.string() }),
  family: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  note: z.string().nullable(),
  startedAt: isoDateTimeSchema,
  /** User ids in TicketYa. */
  startedBy: z.string(),
  appliedAt: isoDateTimeSchema.nullable(),
  appliedBy: z.string().nullable(),
  cancelledAt: isoDateTimeSchema.nullable(),
  cancelledBy: z.string().nullable(),
  cancelReason: z.string().nullable(),
});
export type Count = z.infer<typeof countSchema>;

export const countDetailSchema = countSchema.extend({
  /** Products nobody counted yet. Zero once it is not open. */
  pending: z.number().int(),
  counted: z.number().int(),
  different: z.number().int(),
});
export type CountDetail = z.infer<typeof countDetailSchema>;

export const countLineSchema = z.object({
  product: z.object({ id: z.uuid(), code: z.string(), sku: z.string().nullable(), name: z.string(), unit: z.string() }),
  /** Null while nobody counted it. */
  countedQuantity: z.string().nullable(),
  countedAt: isoDateTimeSchema.nullable(),
  countedBy: z.string().nullable(),
  /** What the stock says it had when it was counted; what it has now, if nobody did. */
  expectedQuantity: z.string(),
  /** Counted minus expected. */
  difference: z.string().nullable(),
});
export type CountLine = z.infer<typeof countLineSchema>;

export const countResponseSchema = z.object({ count: countDetailSchema });
export type CountResponse = z.infer<typeof countResponseSchema>;
export const countsResponseSchema = pageInfoSchema.extend({ counts: z.array(countSchema) });
export type CountsResponse = z.infer<typeof countsResponseSchema>;
export const countLinesResponseSchema = pageInfoSchema.extend({ lines: z.array(countLineSchema) });
export type CountLinesResponse = z.infer<typeof countLinesResponseSchema>;
/** The ones just saved, by id. */
export const savedCountLinesResponseSchema = z.object({ lines: z.array(countLineSchema) });
export type SavedCountLinesResponse = z.infer<typeof savedCountLinesResponseSchema>;
