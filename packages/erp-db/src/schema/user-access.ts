import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { ROLES } from "../roles";
import { branch } from "./branch";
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
    /** Works in every branch, also in those created later. Otherwise, in those of `user_branch`. */
    allBranches: boolean("all_branches").notNull().default(false),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("user_access_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("user_access_user_idx").on(t.tenantId, t.userId).where(sql`${t.deletedAt} is null`),
    check("user_access_roles_check", sql`cardinality(${t.roles}) > 0`),
  ],
);

/** A branch where someone works. What they do there depends on their roles. */
export const userBranch = pgTable(
  "user_branch",
  {
    id: id(),
    tenantId: tenantId(),
    userAccessId: uuid("user_access_id").notNull(),
    branchId: uuid("branch_id").notNull(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("user_branch_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("user_branch_branch_idx").on(t.tenantId, t.userAccessId, t.branchId).where(sql`${t.deletedAt} is null`),
    foreignKey({
      name: "user_branch_access_fk",
      columns: [t.tenantId, t.userAccessId],
      foreignColumns: [userAccess.tenantId, userAccess.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "user_branch_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
  ],
);
