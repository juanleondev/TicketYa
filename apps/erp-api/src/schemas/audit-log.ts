import { isoDateTimeSchema, limaDateSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";

/** Fields that say nothing to the user: the screen does not show them, nor does `q` look in them. */
export const AUDIT_HIDDEN_FIELDS = ["id", "tenantId", "createdAt", "updatedAt", "deletedAt", "deletedBy"];

export const auditLogQuerySchema = pageQuerySchema
  .extend({
    entity: z.string().min(1).optional(),
    entityId: z.string().min(1).optional(),
    /** Text in the values before or after the change. */
    q: z.string().trim().min(1).max(100).optional(),
    /** Lima days, both included. */
    from: limaDateSchema.optional(),
    to: limaDateSchema.optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, { path: ["to"] });
export type AuditLogQuery = z.infer<typeof auditLogQuerySchema>;

export const auditLogResponseSchema = pageInfoSchema.extend({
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
