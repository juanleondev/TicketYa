import { type Database, schema } from "@ticketya/db";
import { type AdminSeller, hashPin, newId, SELLER_EMAIL_DOMAIN } from "@ticketya/shared";
import { and, asc, eq } from "drizzle-orm";
import { fail } from "../lib/errors";

const { auditLog, cashierPin, member, user } = schema;

function selectMembers(db: Database) {
  return db
    .select({
      id: user.id,
      memberId: member.id,
      name: user.name,
      email: user.email,
      role: member.role,
      pinHash: cashierPin.pinHash,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .leftJoin(cashierPin, and(eq(cashierPin.tenantId, member.organizationId), eq(cashierPin.userId, member.userId)));
}

type MemberRow = Awaited<ReturnType<typeof selectMembers>>[number];

function toSeller({ pinHash, ...row }: MemberRow): AdminSeller {
  return { ...row, hasPin: pinHash !== null, pinOnly: row.email.endsWith(`@${SELLER_EMAIL_DOMAIN}`) };
}

export async function listSellers(db: Database, tenantId: string): Promise<AdminSeller[]> {
  const rows = await selectMembers(db).where(eq(member.organizationId, tenantId)).orderBy(asc(user.name));
  return rows.map(toSeller);
}

async function getSeller(db: Database, tenantId: string, userId: string): Promise<AdminSeller> {
  const [row] = await selectMembers(db).where(and(eq(member.organizationId, tenantId), eq(member.userId, userId)));
  if (!row) fail(404, "Vendedor no encontrado.");
  return toSeller(row);
}

/** Sellers with a PIN, for the POS bootstrap (verified offline on the device). */
export async function listPosSellers(db: Database, tenantId: string) {
  return db
    .select({ id: user.id, name: user.name, pinHash: cashierPin.pinHash })
    .from(cashierPin)
    .innerJoin(member, and(eq(member.organizationId, cashierPin.tenantId), eq(member.userId, cashierPin.userId)))
    .innerJoin(user, eq(user.id, cashierPin.userId))
    .where(eq(cashierPin.tenantId, tenantId))
    .orderBy(asc(user.name));
}

/**
 * Creates a PIN-only seller: a user with a placeholder email and no
 * `account` row (so no password login), a `member` row and the PIN hash.
 */
export async function createSeller(db: Database, tenantId: string, name: string, pin: string): Promise<AdminSeller> {
  const userId = newId();
  const now = new Date();
  await db.batch([
    db.insert(user).values({
      id: userId,
      name,
      email: `seller-${crypto.randomUUID()}@${SELLER_EMAIL_DOMAIN}`,
      emailVerified: false,
      createdAt: now,
      updatedAt: now,
    }),
    db.insert(member).values({ id: newId(), organizationId: tenantId, userId, role: "member", createdAt: now }),
    db.insert(cashierPin).values({ tenantId, userId, pinHash: await hashPin(pin) }),
  ]);
  return getSeller(db, tenantId, userId);
}

/** Sets or replaces the PIN of any member of the tenant, including the caller. */
export async function setSellerPin(
  db: Database,
  tenantId: string,
  actorId: string,
  userId: string,
  pin: string,
): Promise<AdminSeller> {
  await getSeller(db, tenantId, userId);
  const pinHash = await hashPin(pin);
  const now = new Date();
  await db.batch([
    db
      .insert(cashierPin)
      .values({ tenantId, userId, pinHash })
      .onConflictDoUpdate({ target: [cashierPin.tenantId, cashierPin.userId], set: { pinHash, updatedAt: now } }),
    db.insert(auditLog).values({
      id: newId(),
      tenantId,
      userId: actorId,
      action: "set_pin",
      entity: "user",
      entityId: userId,
    }),
  ]);
  return getSeller(db, tenantId, userId);
}
