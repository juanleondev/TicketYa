import type { ErpIdentity, ErpMember } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/db";
import { newId, SELLER_EMAIL_DOMAIN } from "@ticketya/shared";
import { and, asc, eq, gt, inArray, isNotNull, isNull, notLike } from "drizzle-orm";
import { fail } from "../lib/errors";
import { sha256Hex } from "../lib/hash";
import { randomToken } from "../lib/tokens";

const { erpSession, member, session, tenantSettings, user } = schema;

const CODE_TTL_MS = 60_000;

/** Better Auth stores several roles comma-separated. */
const isOwner = (role: string) => role.split(",").some((name) => name.trim() === "owner");

/**
 * Starts a sign-in to the ERP and returns its one-time code. It enters the active business or, when
 * that one does not have the ERP, the oldest of the user's that does: no screen changes the active
 * one. 403 without any.
 */
export async function createErpCode(
  db: Database,
  { id: sessionId, userId, activeTenantId }: { id: string; userId: string; activeTenantId: string | null },
): Promise<string> {
  const tenants = await db
    .select({ id: member.organizationId })
    .from(member)
    .innerJoin(tenantSettings, eq(tenantSettings.tenantId, member.organizationId))
    .where(and(eq(member.userId, userId), isNotNull(tenantSettings.erpEnabledAt)))
    .orderBy(asc(member.createdAt), asc(member.id));
  const tenantId = (tenants.find(({ id }) => id === activeTenantId) ?? tenants[0])?.id;
  if (!tenantId) fail(403, "Tu negocio no tiene el ERP activado.");

  const code = randomToken();
  await db.insert(erpSession).values({
    id: newId(),
    tenantId,
    userId,
    sessionId,
    codeHash: await sha256Hex(code),
    codeExpiresAt: new Date(Date.now() + CODE_TTL_MS),
  });
  return code;
}

/** Exchanges the code for a session token. One statement, so two attempts cannot both succeed. */
export async function redeemErpCode(db: Database, code: string): Promise<string | null> {
  const token = randomToken();
  const redeemed = await db
    .update(erpSession)
    .set({ tokenHash: await sha256Hex(token) })
    .where(
      and(
        eq(erpSession.codeHash, await sha256Hex(code)),
        isNull(erpSession.tokenHash),
        gt(erpSession.codeExpiresAt, new Date()),
      ),
    )
    .returning({ id: erpSession.id });
  return redeemed.length > 0 ? token : null;
}

/** The TicketYa session, the membership and the ERP of the tenant are checked every time. */
export async function findErpIdentity(db: Database, token: string): Promise<ErpIdentity | null> {
  const [row] = await db
    .select({ tenantId: erpSession.tenantId, userId: user.id, name: user.name, role: member.role })
    .from(erpSession)
    .innerJoin(session, and(eq(session.id, erpSession.sessionId), eq(session.userId, erpSession.userId)))
    .innerJoin(user, eq(user.id, erpSession.userId))
    .innerJoin(member, and(eq(member.organizationId, erpSession.tenantId), eq(member.userId, erpSession.userId)))
    .innerJoin(tenantSettings, eq(tenantSettings.tenantId, erpSession.tenantId))
    .where(
      and(
        eq(erpSession.tokenHash, await sha256Hex(token)),
        isNull(erpSession.revokedAt),
        gt(session.expiresAt, new Date()),
        isNotNull(tenantSettings.erpEnabledAt),
      ),
    );
  if (!row) return null;
  return { tenantId: row.tenantId, user: { id: row.userId, name: row.name }, isOwner: isOwner(row.role) };
}

/**
 * Ends the TicketYa session too, as its own sign-out does: otherwise the next visit would sign in
 * again. Both or neither, so a repeated sign-out never finds the work half done.
 */
export async function endErpSession(db: Database, token: string): Promise<void> {
  const ofToken = eq(erpSession.tokenHash, await sha256Hex(token));
  await db.batch([
    db
      .delete(session)
      .where(inArray(session.id, db.select({ id: erpSession.sessionId }).from(erpSession).where(ofToken))),
    db
      .update(erpSession)
      .set({ revokedAt: new Date() })
      .where(and(ofToken, isNull(erpSession.revokedAt))),
  ]);
}

export async function listErpMembers(db: Database, tenantId: string): Promise<ErpMember[]> {
  const rows = await db
    .select({ id: user.id, name: user.name, email: user.email, role: member.role })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, tenantId), notLike(user.email, `%@${SELLER_EMAIL_DOMAIN}`)))
    .orderBy(asc(user.name), asc(user.id));
  return rows.map(({ role, ...row }) => ({ ...row, isOwner: isOwner(role) }));
}
