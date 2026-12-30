import { z } from "zod";
import { productSchema } from "./product";
import { saleNoteInputSchema } from "./sale-note";

export const syncPushRequestSchema = z.object({
  // Kept under D1's 100 bound-parameter limit for the `IN (...)` lookups.
  saleNotes: z.array(saleNoteInputSchema).max(50),
});
export type SyncPushRequest = z.infer<typeof syncPushRequestSchema>;

export const syncPushResponseSchema = z.object({
  /** Includes notes that were already stored, so retries are safe. */
  accepted: z.array(z.string()),
  rejected: z.array(z.object({ id: z.string(), reason: z.string() })),
  /**
   * Sale notes stored apart because another one has their number. An administrator records or discards
   * each one, and a discarded one can still be recorded: until then each push answers the same. Never
   * for cash movements.
   */
  held: z.array(z.object({ id: z.string(), discarded: z.boolean() })).optional(),
});
export type SyncPushResponse = z.infer<typeof syncPushResponseSchema>;

export const syncPullQuerySchema = z.object({
  cursor: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export type SyncPullQuery = z.infer<typeof syncPullQuerySchema>;

export const syncPullResponseSchema = z.object({
  products: z.array(productSchema),
  cursor: z.number().int(),
  hasMore: z.boolean(),
});
export type SyncPullResponse = z.infer<typeof syncPullResponseSchema>;
