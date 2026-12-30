/** Notice of a message that does not fit in a queue. */
import { z } from "zod";

/**
 * `message.large` v1: goes in the queue instead of a message that is too big for it, with the same id, tenant
 * and time. Its reader asks for the whole one with `ErpService.readMessage`, and confirms it like any other.
 */
export const largeMessageV1Schema = z.object({
  /** Type of the whole message. */
  type: z.string(),
});
export type LargeMessageV1 = z.infer<typeof largeMessageV1Schema>;
