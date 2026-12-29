import { isoDateTimeSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";

export const auditLogQuerySchema = pageQuerySchema.extend({
  entity: z.string().min(1).optional(),
  entityId: z.string().min(1).optional(),
});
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
