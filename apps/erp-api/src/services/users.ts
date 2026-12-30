import type { ErpMember } from "@ticketya/contracts";
import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { fail } from "../lib/errors";
import type { Branches, Session } from "../lib/session";
import type { Write } from "../lib/write";
import type { SetUserRolesRequest, User } from "../schemas/users";
import { BRANCH_NOT_FOUND } from "./branches";
import { lockCompany } from "./company";

const { branch, userAccess, userBranch } = schema;

/** Roles and branches: what a session has besides the person. */
type Access = Pick<Session, "roles" | "branches">;

const NO_ACCESS = { roles: [], branches: [] };

function toUser({ id, name, email, isOwner }: ErpMember, access: Access = NO_ACCESS): User {
  const { roles, branches }: Access = isOwner ? { roles: ["owner"], branches: "all" } : access;
  return { id, name, email, roles, branches, isTenantOwner: isOwner };
}

/** Everyone with access, with their branches, in one query: it runs on every request. */
async function findAccess(db: Database | Transaction, tenantId: string, condition?: SQL) {
  const rows = await db
    .select({
      access: userAccess,
      branchIds: sql<string[]>`coalesce(array_agg(${userBranch.branchId}::text order by ${userBranch.branchId})
        filter (where ${userBranch.id} is not null), '{}')`,
    })
    .from(userAccess)
    .leftJoin(
      userBranch,
      and(
        eq(userBranch.tenantId, userAccess.tenantId),
        eq(userBranch.userAccessId, userAccess.id),
        isNull(userBranch.deletedAt),
      ),
    )
    .where(and(eq(userAccess.tenantId, tenantId), isNull(userAccess.deletedAt), condition))
    .groupBy(userAccess.id);
  return rows.map(({ access, branchIds }) => ({
    row: access,
    roles: access.roles,
    branches: access.allBranches ? ("all" as const) : branchIds,
  }));
}

/** Null when nobody gave them access. */
export async function findUserAccess(db: Database, tenantId: string, userId: string): Promise<Access | null> {
  const [found] = await findAccess(db, tenantId, eq(userAccess.userId, userId));
  return found ? { roles: found.roles, branches: found.branches } : null;
}

export async function listUsers(db: Database, tenantId: string, members: ErpMember[]): Promise<User[]> {
  const access = new Map((await findAccess(db, tenantId)).map((found) => [found.row.userId, found]));
  return members.map((member) => toUser(member, access.get(member.id)));
}

/** Leaves the person with these branches, and only these. */
async function setBranches({ tx, tenantId, userId }: Write, userAccessId: string, before: Branches, after: Branches) {
  const [had, wants] = [before, after].map((branches) => new Set(branches === "all" ? [] : branches)) as [
    Set<string>,
    Set<string>,
  ];
  const removed = [...had].filter((id) => !wants.has(id));
  const added = [...wants].filter((id) => !had.has(id));
  if (removed.length > 0) {
    await tx
      .update(userBranch)
      .set({ deletedAt: new Date(), deletedBy: userId })
      .where(
        and(
          eq(userBranch.tenantId, tenantId),
          eq(userBranch.userAccessId, userAccessId),
          inArray(userBranch.branchId, removed),
          isNull(userBranch.deletedAt),
        ),
      );
  }
  if (added.length > 0) {
    const mine = and(eq(branch.tenantId, tenantId), inArray(branch.id, added), isNull(branch.deletedAt));
    if ((await tx.$count(branch, mine)) !== added.length) fail(404, BRANCH_NOT_FOUND);
    await tx.insert(userBranch).values(added.map((branchId) => ({ tenantId, userAccessId, branchId })));
  }
}

/** `member` comes from TicketYa, asked before the transaction. */
export async function setUserAccess(w: Write, member: ErpMember, input: SetUserRolesRequest): Promise<User> {
  const { tx, tenantId, userId: actorId, audit } = w;
  if (member.isOwner) fail(409, "El dueño del negocio siempre tiene acceso a todo.");
  // Two changes for the same user may both find no row to lock, so they take turns on the company.
  await lockCompany(w);
  const [current] = await findAccess(tx, tenantId, eq(userAccess.userId, member.id));
  const { roles } = input;
  const had = current?.branches ?? [];
  const branches = roles.length === 0 ? [] : normalize(input.branches ?? had);

  const before = current && { ...current.row, branches: had };
  if (roles.length === 0) {
    if (!before) fail(409, "Esta persona no tiene acceso al ERP.");
    await setBranches(w, before.id, had, []);
    const [row] = await tx
      .update(userAccess)
      .set({ deletedAt: new Date(), deletedBy: actorId })
      .where(eq(userAccess.id, before.id))
      .returning();
    const after = { ...row, branches };
    await audit({ action: "user_access.deleted", entity: "user_access", entityId: before.id, before, after });
    return toUser(member);
  }
  const values = { roles, allBranches: branches === "all" };
  const [row] = before
    ? await tx.update(userAccess).set(values).where(eq(userAccess.id, before.id)).returning()
    : await tx
        .insert(userAccess)
        .values({ ...values, tenantId, userId: member.id })
        .returning();
  if (!row) throw new Error("The access was not saved");
  await setBranches(w, row.id, had, branches);
  await audit({
    action: before ? "user_access.updated" : "user_access.created",
    entity: "user_access",
    entityId: row.id,
    before,
    after: { ...row, branches },
  });
  return toUser(member, { roles, branches });
}

const normalize = (branches: Branches): Branches => (branches === "all" ? "all" : [...new Set(branches)].sort());
