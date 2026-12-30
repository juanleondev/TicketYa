import { isoDateTimeSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";
import { daySchema } from "./fields";

/** Fields that say nothing to the user: the screen does not show them, nor does `q` look in them. */
export const AUDIT_HIDDEN_FIELDS = [
  "id",
  "tenantId",
  "createdAt",
  "updatedAt",
  "deletedAt",
  "deletedBy",
  "searchText",
  "partyId",
  "taxCheckedAt",
  "seriesId",
  "customerId",
  "purchaseId",
  "documentId",
  "creditId",
  "affectedId",
  "issuedBy",
  "sendNextAt",
  "sendTries",
  "attemptId",
  "documentId",
  "saleNoteId",
  "recipientId",
  "salesDocumentId",
  "transferId",
  "guideId",
];

const filtersSchema = pageQuerySchema.extend({
  entity: z.string().min(1).optional(),
  entityId: z.string().min(1).optional(),
  /** Lima days, both included. */
  from: daySchema.optional(),
  to: daySchema.optional(),
});
const inOrder = ({ from, to }: { from?: string; to?: string }) => !from || !to || from <= to;

export const auditLogQuerySchema = filtersSchema.refine(inOrder, { path: ["to"] });

/** Sent in the body, never in the URL: Cloudflare logs URLs, and names and documents are personal data. */
export const searchAuditLogRequestSchema = filtersSchema
  .extend({
    /** Text in the values before or after the change. */
    q: z.string().trim().min(1).max(100).optional(),
  })
  .refine(inOrder, { path: ["to"] });
/** Both ways of asking: only a search has `q`. */
export type AuditLogQuery = z.infer<typeof searchAuditLogRequestSchema>;

export const auditLogResponseSchema = pageInfoSchema.extend({
  /**
   * The current name, by id, of what the rows of this page point to: families, suppliers, branches...
   * Also of the deleted ones.
   */
  names: z.record(z.string(), z.string()),
  entries: z.array(
    z.object({
      id: z.uuid(),
      /** Null when the system made the change. */
      userId: z.string().nullable(),
      action: z.string(),
      entity: z.string(),
      entityId: z.string(),
      before: z.unknown(),
      after: z.unknown(),
      createdAt: isoDateTimeSchema,
    }),
  ),
});
export type AuditLogResponse = z.infer<typeof auditLogResponseSchema>;
