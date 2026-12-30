/** The name behind a RUC or DNI, for the seller who is typing it at a register. */
import { z } from "zod";
import { idSchema } from "./fields";

/** Personal data: neither side logs the number or the name. */
export const customerNameRequestSchema = z.object({
  tenantId: idSchema,
  docType: z.enum(["dni", "ruc"]),
  docNumber: z.string().regex(/^(\d{8}|\d{11})$/),
});
export type CustomerNameRequest = z.infer<typeof customerNameRequestSchema>;

/**
 * - `found`: from the customers of the business, or from the outside service of the ERP.
 * - `not_found`: nobody has that number.
 * - `unavailable`: it cannot be known now, so the seller types the name.
 */
export const customerNameAnswerSchema = z.discriminatedUnion("status", [
  /** As long as a sale takes: see `saleCustomerSchema`. */
  z.object({ status: z.literal("found"), name: z.string().min(1).max(200) }),
  z.object({ status: z.literal("not_found") }),
  z.object({ status: z.literal("unavailable") }),
]);
export type CustomerNameAnswer = z.infer<typeof customerNameAnswerSchema>;
