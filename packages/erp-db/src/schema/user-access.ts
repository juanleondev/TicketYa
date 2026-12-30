import { sql } from "drizzle-orm";
import { check, pgTable, text, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { ROLES } from "../roles";
import { id, softDelete, timestamps } from "./columns";
import { tenantId } from "./tenant";

/**
 * Roles in the ERP of a TicketYa user. Without a row, the user cannot enter. The owner of the
 * business in TicketYa needs none: they are always an owner here.
 */
export const userAccess = pgTable(
  "user_access",
  {
    id: id(),
    tenantId: tenantId(),
    /** User id in TicketYa. */
    userId: text("user_id").notNull(),
    roles: text("roles", { enum: ROLES }).array().notNull(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("user_access_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("user_access_user_idx").on(t.tenantId, t.userId).where(sql`${t.deletedAt} is null`),
    check("user_access_roles_check", sql`cardinality(${t.roles}) > 0`),
  ],
);
