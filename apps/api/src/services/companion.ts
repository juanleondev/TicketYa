import { type Database, schema } from "@ticketya/db";
import {
  type CompanionClaimResponse,
  type CompanionInfo,
  type CompanionStatus,
  newId,
  PAIR_CODE_ALPHABET,
  PAIR_CODE_LENGTH,
} from "@ticketya/shared";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { fail, isUniqueViolation } from "../lib/errors";
import { sha256Hex } from "../lib/hash";
import { randomToken } from "../lib/tokens";

const { auditLog, companionLink, register, store, tenantSettings } = schema;

/** How long a pairing code shown on the register can be claimed. */
export const PAIR_CODE_TTL_MS = 2 * 60 * 1000;
/** How long a linked phone keeps working: one long shift. */
export const COMPANION_TTL_MS = 12 * 60 * 60 * 1000;

const INVALID_CODE = "El código no es válido o ya venció. Genera uno nuevo en la caja.";

export function generatePairCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(PAIR_CODE_LENGTH));
  // 256 is a multiple of the 32-letter alphabet, so the modulo is unbiased.
  return [...bytes].map((byte) => PAIR_CODE_ALPHABET[byte % PAIR_CODE_ALPHABET.length]).join("");
}

/** Links of a register that are not revoked, newest first. */
function liveLinks(db: Database, tenantId: string, registerId: string) {
  return db
    .select()
    .from(companionLink)
    .where(
      and(
        eq(companionLink.tenantId, tenantId),
        eq(companionLink.registerId, registerId),
        isNull(companionLink.revokedAt),
      ),
    )
    .orderBy(desc(companionLink.createdAt));
}

export async function getCompanionStatus(
  db: Database,
  tenantId: string,
  registerId: string,
  now = new Date(),
): Promise<CompanionStatus> {
  const links = await liveLinks(db, tenantId, registerId);
  const base = { pairCodeExpiresAt: null, expiresAt: null, serverTime: now.toISOString() };
  const linked = links.find((link) => link.claimedAt && link.expiresAt && link.expiresAt > now);
  if (linked?.expiresAt) return { ...base, status: "linked", expiresAt: linked.expiresAt.toISOString() };
  const pairing = links.find((link) => !link.claimedAt && link.pairCodeExpiresAt > now);
  if (pairing) return { ...base, status: "pairing", pairCodeExpiresAt: pairing.pairCodeExpiresAt.toISOString() };
  return { ...base, status: "none" };
}

/** Revokes every link of the register: the linked phone and any unclaimed code. */
export async function unlinkCompanion(db: Database, tenantId: string, registerId: string): Promise<void> {
  const now = new Date();
  await db
    .update(companionLink)
    .set({ revokedAt: now, pairCodeHash: null })
    .where(
      and(
        eq(companionLink.tenantId, tenantId),
        eq(companionLink.registerId, registerId),
        isNull(companionLink.revokedAt),
      ),
    );
}

/**
 * Starts pairing a phone with the register: revokes the previous phone and
 * code, and returns a new one-time code that expires in `PAIR_CODE_TTL_MS`.
 */
export async function startPairing(
  db: Database,
  tenantId: string,
  registerId: string,
): Promise<{ code: string; status: CompanionStatus }> {
  await unlinkCompanion(db, tenantId, registerId);
  for (let attempt = 0; ; attempt++) {
    const code = generatePairCode();
    const now = new Date();
    const linkId = newId();
    try {
      await db.batch([
        db.insert(companionLink).values({
          id: linkId,
          tenantId,
          registerId,
          pairCodeHash: await sha256Hex(code),
          pairCodeExpiresAt: new Date(now.getTime() + PAIR_CODE_TTL_MS),
        }),
        db.insert(auditLog).values({
          id: newId(),
          tenantId,
          registerId,
          action: "companion_pair",
          entity: "companion_link",
          entityId: linkId,
        }),
      ]);
      return { code, status: await getCompanionStatus(db, tenantId, registerId, now) };
    } catch (error) {
      // Another register holds the same code (a stale, unclaimed one): try a new code.
      if (!isUniqueViolation(error, "pair_code_hash") || attempt >= 2) throw error;
    }
  }
}

async function companionInfo(
  db: Database,
  tenantId: string,
  registerId: string,
  expiresAt: Date,
): Promise<CompanionInfo> {
  const [row] = await db
    .select({ registerName: register.name, storeName: store.name, businessName: tenantSettings.businessName })
    .from(register)
    .innerJoin(store, eq(store.id, register.storeId))
    .innerJoin(tenantSettings, eq(tenantSettings.tenantId, register.tenantId))
    .where(and(eq(register.tenantId, tenantId), eq(register.id, registerId)));
  if (!row) fail(404, "Caja no encontrada.");
  return { ...row, expiresAt: expiresAt.toISOString() };
}

/** Exchanges a pairing code for the phone's token. Each code works once. */
export async function claimPairing(db: Database, code: string): Promise<CompanionClaimResponse> {
  const now = new Date();
  const pairCodeHash = await sha256Hex(code);
  const link = await db.query.companionLink.findFirst({
    where: and(
      eq(companionLink.pairCodeHash, pairCodeHash),
      isNull(companionLink.claimedAt),
      isNull(companionLink.revokedAt),
      gt(companionLink.pairCodeExpiresAt, now),
    ),
  });
  if (!link) fail(404, INVALID_CODE);

  const token = randomToken();
  const expiresAt = new Date(now.getTime() + COMPANION_TTL_MS);
  const claimed = await db
    .update(companionLink)
    .set({ pairCodeHash: null, tokenHash: await sha256Hex(token), claimedAt: now, expiresAt })
    // Guard against two phones claiming the same code at once.
    .where(and(eq(companionLink.id, link.id), eq(companionLink.pairCodeHash, pairCodeHash)))
    .returning({ id: companionLink.id });
  if (claimed.length === 0) fail(404, INVALID_CODE);

  await db.insert(auditLog).values({
    id: newId(),
    tenantId: link.tenantId,
    registerId: link.registerId,
    action: "companion_claim",
    entity: "companion_link",
    entityId: link.id,
  });
  return { token, ...(await companionInfo(db, link.tenantId, link.registerId, expiresAt)) };
}

/** Live link of a phone token, or null when it is unknown, revoked, expired or its register is inactive. */
export async function findCompanionByToken(db: Database, token: string) {
  const [row] = await db
    .select({
      id: companionLink.id,
      tenantId: companionLink.tenantId,
      registerId: companionLink.registerId,
      storeId: register.storeId,
      expiresAt: companionLink.expiresAt,
      revokedAt: companionLink.revokedAt,
      registerActive: register.active,
    })
    .from(companionLink)
    .innerJoin(register, eq(register.id, companionLink.registerId))
    .where(eq(companionLink.tokenHash, await sha256Hex(token)));
  if (!row?.expiresAt || row.revokedAt || row.expiresAt <= new Date() || !row.registerActive) return null;
  return { ...row, expiresAt: row.expiresAt };
}

export async function getCompanionInfo(
  db: Database,
  link: { tenantId: string; registerId: string; expiresAt: Date },
): Promise<CompanionInfo> {
  return companionInfo(db, link.tenantId, link.registerId, link.expiresAt);
}

/** The phone unlinks itself. */
export async function revokeCompanionLink(db: Database, tenantId: string, linkId: string): Promise<void> {
  await db
    .update(companionLink)
    .set({ revokedAt: new Date() })
    .where(and(eq(companionLink.tenantId, tenantId), eq(companionLink.id, linkId)));
}
