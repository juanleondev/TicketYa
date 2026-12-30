import type { ErpMember } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/erp-db";
import type { Role } from "@ticketya/erp-db/roles";
import { and, eq, isNull } from "drizzle-orm";
import { fail } from "../lib/errors";
import type { Write } from "../lib/write";
import type { User } from "../schemas/users";
import { lockCompany } from "./company";

const { userAccess } = schema;

function toUser({ id, name, email, isOwner }: ErpMember, roles: Role[]): User {
  return { id, name, email, roles: isOwner ? ["owner"] : roles, isTenantOwner: isOwner };
}

export async function findUserRoles(db: Database, tenantId: string, userId: string): Promise<Role[]> {
  const [row] = await db
    .select({ roles: userAccess.roles })
    .from(userAccess)
    .where(and(eq(userAccess.tenantId, tenantId), eq(userAccess.userId, userId), isNull(userAccess.deletedAt)));
  return row?.roles ?? [];
}

export async function listUsers(db: Database, tenantId: string, members: ErpMember[]): Promise<User[]> {
  const rows = await db
    .select({ userId: userAccess.userId, roles: userAccess.roles })
    .from(userAccess)
    .where(and(eq(userAccess.tenantId, tenantId), isNull(userAccess.deletedAt)));
  const roles = new Map(rows.map((row) => [row.userId, row.roles]));
  return members.map((member) => toUser(member, roles.get(member.id) ?? []));
}

/** `member` comes from TicketYa, asked before the transaction. */
export async function setUserRoles(
  { tx, tenantId, userId: actorId, audit }: Write,
  member: ErpMember,
  roles: Role[],
): Promise<User> {
  if (member.isOwner) fail(409, "El dueño del negocio siempre tiene acceso a todo.");
  // Two changes for the same user may both find no row to lock, so they take turns on the company.
  await lockCompany(tx, tenantId);
  const [before] = await tx
    .select()
    .from(userAccess)
    .where(and(eq(userAccess.tenantId, tenantId), eq(userAccess.userId, member.id), isNull(userAccess.deletedAt)));

  const entry = { entity: "user_access", before };
  if (roles.length === 0) {
    if (!before) fail(409, "Esta persona no tiene acceso al ERP.");
    const [after] = await tx
      .update(userAccess)
      .set({ deletedAt: new Date(), deletedBy: actorId })
      .where(eq(userAccess.id, before.id))
      .returning();
    await audit({ ...entry, action: "user_access.deleted", entityId: before.id, after });
  } else if (before) {
    const [after] = await tx.update(userAccess).set({ roles }).where(eq(userAccess.id, before.id)).returning();
    await audit({ ...entry, action: "user_access.updated", entityId: before.id, after });
  } else {
    const [after] = await tx.insert(userAccess).values({ tenantId, userId: member.id, roles }).returning();
    if (!after) throw new Error("The access was not inserted");
    await audit({ ...entry, action: "user_access.created", entityId: after.id, after });
  }
  return toUser(member, roles);
}
