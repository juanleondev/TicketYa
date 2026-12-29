/** Answer to a message that came through a queue, in either direction. */
import { z } from "zod";
import { reasonSchema } from "./fields";

/**
 * `message.receipt` v1: the other side stored the message, so its sender can
 * stop sending it. A message without a receipt is sent again, and a repeated
 * message is answered again. A receipt itself is never answered. When a review
 * ends, another one follows with `processed`: the newest `occurredAt` wins.
 */
export const receiptV1Schema = z
  .object({
    /** Id of the message being answered. */
    messageId: z.uuid(),
    /** `in_review`: received and safe, but someone has to look at it there. */
    outcome: z.enum(["processed", "in_review"]),
    /** Why it is in review, in Spanish: the user reads it. */
    reason: reasonSchema.nullable(),
  })
  .refine((receipt) => receipt.outcome === "processed" || receipt.reason, {
    path: ["reason"],
    message: "Required when in review",
  });
export type ReceiptV1 = z.infer<typeof receiptV1Schema>;
