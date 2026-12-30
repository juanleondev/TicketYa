import { isoDateTimeSchema } from "@ticketya/shared";
import { z } from "zod";
import { INVALID_STATUSES, type SalesDocument } from "./sales-documents";

/** The paper it was printed on. */
export const PAPERS = ["a4", "80mm"] as const;
/** `link`: its link to download it was made, see `document-links.ts`. */
export const DELIVERY_METHODS = [...PAPERS, "link"] as const;

export const addDeliveryRequestSchema = z.strictObject({ method: z.enum(PAPERS) });
export type AddDeliveryRequest = z.infer<typeof addDeliveryRequestSchema>;

export const deliverySchema = z.object({
  id: z.uuid(),
  method: z.enum(DELIVERY_METHODS),
  at: isoDateTimeSchema,
  /** User id, whose name is at `GET /users/names`. */
  by: z.string(),
});
export type Delivery = z.infer<typeof deliverySchema>;
export type DeliveryResponse = { delivery: Delivery };
/** Oldest first. Empty: as far as the ERP knows, the customer does not have it. */
export type DeliveriesResponse = { deliveries: Delivery[] };

/** Whether it may be given to the customer: never one that is not valid, or that SUNAT cannot take as it is. */
export const isDeliverable = (status: SalesDocument["status"]) =>
  !(["needs_fix", "conflict", ...INVALID_STATUSES] as string[]).includes(status);
