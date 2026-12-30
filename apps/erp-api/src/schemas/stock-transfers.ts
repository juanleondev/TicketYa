import { isoDateTimeSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";
import { despatchGuideSchema, transferGuideRequestSchema } from "./despatch-guides";
import { countedProductIdsSchema, optionalText } from "./fields";

const uuid = z.uuid().toLowerCase();
/** In the unit of the product, 4 decimals at most, as text: `"2.5"`. */
export const quantitySchema = z.string().regex(/^\d{1,10}(\.\d{1,4})?$/);

export const TRANSFER_STATUSES = ["sent", "received", "cancelled"] as const;

export const sendTransferRequestSchema = z.strictObject({
  /** Of a branch where the user works. */
  fromWarehouseId: uuid,
  /** Of any branch. */
  toWarehouseId: uuid,
  note: optionalText(500).optional(),
  lines: z
    .array(z.strictObject({ productId: uuid, quantity: quantitySchema.refine((value) => Number(value) > 0) }))
    .min(1)
    .max(500)
    // Each product once, so that what arrives is compared with one quantity.
    .refine((lines) => new Set(lines.map((line) => line.productId)).size === lines.length),
  /** Issues its despatch guide too, all or nothing. Only between branches: SUNAT asks for one (R18). */
  guide: transferGuideRequestSchema.optional(),
});
export type SendTransferRequest = z.infer<typeof sendTransferRequestSchema>;

export const receiveTransferRequestSchema = z.strictObject({
  /** Every line of the transfer, also what did not arrive: `"0"`. */
  lines: z
    .array(z.strictObject({ id: uuid, receivedQuantity: quantitySchema }))
    .min(1)
    .max(500),
  /** Required when something arrived in another quantity. */
  note: optionalText(500).optional(),
  countedProductIds: countedProductIdsSchema,
});
export type ReceiveTransferRequest = z.infer<typeof receiveTransferRequestSchema>;

export const cancelTransferRequestSchema = z.strictObject({
  reason: z.string().trim().min(1).max(500),
  countedProductIds: countedProductIdsSchema,
});
export type CancelTransferRequest = z.infer<typeof cancelTransferRequestSchema>;

export const transferListQuerySchema = pageQuerySchema.extend({
  status: z.enum(TRANSFER_STATUSES).optional(),
  /** What left or arrives there. */
  branchId: uuid.optional(),
  /** With `branchId`, only what leaves it or only what goes to it. */
  direction: z.enum(["out", "in"]).optional(),
  /** Only those that arrived in another quantity. */
  withDifferences: z.enum(["true", "false"]).default("false"),
});
export type TransferListQuery = z.infer<typeof transferListQuerySchema>;

const endSchema = z.object({
  branch: z.object({ id: z.uuid(), name: z.string() }),
  warehouse: z.object({ id: z.uuid(), name: z.string() }),
});
export const transferSchema = z.object({
  id: z.uuid(),
  number: z.number().int(),
  status: z.enum(TRANSFER_STATUSES),
  from: endSchema,
  to: endSchema,
  note: z.string().nullable(),
  sentAt: isoDateTimeSchema,
  /** User ids in TicketYa. */
  sentBy: z.string(),
  receivedAt: isoDateTimeSchema.nullable(),
  receivedBy: z.string().nullable(),
  receivedNote: z.string().nullable(),
  hasDifferences: z.boolean(),
  cancelledAt: isoDateTimeSchema.nullable(),
  cancelledBy: z.string().nullable(),
  cancelReason: z.string().nullable(),
});
export type Transfer = z.infer<typeof transferSchema>;

export const transferDetailSchema = transferSchema.extend({
  /** The last despatch guide it had. */
  guide: despatchGuideSchema.pick({ id: true, series: true, number: true, status: true }).nullable(),
  lines: z.array(
    z.object({
      id: z.uuid(),
      product: z.object({ id: z.uuid(), code: z.string(), name: z.string(), unit: z.string() }),
      quantity: z.string(),
      /** Null until it is received. */
      receivedQuantity: z.string().nullable(),
    }),
  ),
});
export type TransferDetail = z.infer<typeof transferDetailSchema>;

/** What a write left below zero, to warn the user. */
export const shortageSchema = z.object({ productId: z.uuid(), warehouseId: z.uuid(), balance: z.string() });

export const transferResponseSchema = z.object({ transfer: transferDetailSchema });
export type TransferResponse = z.infer<typeof transferResponseSchema>;
export const sendTransferResponseSchema = transferResponseSchema.extend({ shortages: z.array(shortageSchema) });
export type SendTransferResponse = z.infer<typeof sendTransferResponseSchema>;
export const transfersResponseSchema = pageInfoSchema.extend({ transfers: z.array(transferSchema) });
export type TransfersResponse = z.infer<typeof transfersResponseSchema>;
