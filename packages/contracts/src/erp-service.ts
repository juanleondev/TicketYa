import { z } from "zod";
import { centsSchema, documentTypeSchema, idSchema, namedRefSchema, timestampSchema } from "./fields";

/** Who an ERP session token belongs to, answered by TicketYa on every request. */
export const erpIdentitySchema = z.object({
  tenantId: idSchema,
  user: z.object({ id: idSchema, name: z.string() }),
  /** Owner of the business in TicketYa. Every other permission is the ERP's own. */
  isOwner: z.boolean(),
});
export type ErpIdentity = z.infer<typeof erpIdentitySchema>;

/** Someone of the tenant. */
export const erpMemberSchema = z.object({
  id: idSchema,
  name: z.string(),
  email: z.string(),
  isOwner: z.boolean(),
  /** A seller of the registers who cannot sign in to TicketYa, nor to the ERP. */
  onlyPin: z.boolean().default(false),
});
export type ErpMember = z.infer<typeof erpMemberSchema>;

/** A TicketYa store, where registers sell. Deactivated ones too: they keep their past sales. */
export const erpStoreSchema = z.object({ id: idSchema, name: z.string(), active: z.boolean() });
export type ErpStore = z.infer<typeof erpStoreSchema>;

/** Statuses in one call of `saveDocumentStatuses`. */
export const MAX_STATUSES = 50;

/**
 * Where a message of a sale is on its way to the ERP. `review`: someone has to decide in TicketYa whether it goes.
 * `confirmed`: the ERP answered that it has it.
 */
export const erpDeliveryStateSchema = z.enum(["pending", "review", "confirmed"]);
export type ErpDeliveryState = z.infer<typeof erpDeliveryStateSchema>;

/** A sale as TicketYa has it, to compare it with the one of the ERP. */
export const erpSaleCheckSchema = z.object({
  saleNoteId: idSchema,
  series: z.string(),
  number: z.number().int(),
  store: namedRefSchema,
  /** Clock of the register, which can sell offline and send it later. */
  issuedAt: timestampSchema,
  receivedAt: timestampSchema,
  total: centsSchema,
  requestedDocument: documentTypeSchema.nullable(),
  delivery: erpDeliveryStateSchema,
  void: z.object({ at: timestampSchema, delivery: erpDeliveryStateSchema }).nullable(),
});
export type ErpSaleCheck = z.infer<typeof erpSaleCheckSchema>;
export const erpSaleChecksSchema = z.object({
  sales: z.array(erpSaleCheckSchema),
  /** To ask for the rest. Null in the last page. */
  next: z.string().nullable(),
});
export type ErpSaleChecks = z.infer<typeof erpSaleChecksSchema>;

/**
 * What the ERP API calls on the TicketYa API: the `ErpService` entrypoint, reachable only through
 * the service binding. `secret` is `ERP_SERVICE_SECRET`, the same in both Workers: any other Worker
 * of the account could declare the binding. A wrong secret throws.
 */
export interface ErpService {
  /** Exchanges a one-time sign-in code for a new session token. Null when used, expired or unknown. */
  redeemCode(secret: string, code: string): Promise<string | null>;
  /** Null when the session ended, the user left the business or it no longer has the ERP. */
  getIdentity(secret: string, token: string): Promise<ErpIdentity | null>;
  /** Ends the ERP session and the TicketYa session it came from. */
  signOut(secret: string, token: string): Promise<void>;
  listMembers(secret: string, tenantId: string): Promise<ErpMember[]>;
  /** Something of the catalog changed: TicketYa asks for it soon. If this call is lost, the nightly copy brings it. */
  catalogChanged(secret: string, tenantId: string): Promise<void>;
  /** All the stores of the tenant, by name. */
  listStores(secret: string, tenantId: string): Promise<ErpStore[]>;
  /**
   * The ERP saved these messages, by their ids: TicketYa stops sending them. Call it only after the commit.
   * Repeating it does no harm.
   */
  confirmMessages(secret: string, tenantId: string, messageIds: string[]): Promise<void>;
  /** The whole message of a `message.large`, to check with `parseMessage`. Null when the tenant has none with that id. */
  readMessage(secret: string, tenantId: string, messageId: string): Promise<unknown>;
  /**
   * The sales issued from `from` until before `to`, a page at a time, also the voided ones. Without those that are not
   * for the ERP: from before it was enabled, or left out by someone.
   */
  listSales(
    secret: string,
    tenantId: string,
    range: { from: string; to: string; after?: string },
  ): Promise<ErpSaleChecks>;
  /**
   * `document.status` messages of the tenant, up to `MAX_STATUSES`. Answers the ids of those that TicketYa has saved, or
   * that were older than what it had: that is their receipt. The ERP sends the others again.
   */
  saveDocumentStatuses(secret: string, tenantId: string, messages: unknown[]): Promise<string[]>;
}
