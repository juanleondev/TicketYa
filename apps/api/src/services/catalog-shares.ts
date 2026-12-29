import { type Database, schema } from "@ticketya/db";
import {
  type CatalogShare,
  newId,
  PAIR_CODE_ALPHABET,
  SHARE_CODE_LENGTH,
  type ShareInviteResponse,
} from "@ticketya/shared";
import { and, asc, eq, gt, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { fail } from "../lib/errors";
import { sha256Hex } from "../lib/hash";

const { auditLog, catalogShare, tenantSettings } = schema;

/** How long an invite code can be accepted. */
export const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

const INVALID_CODE = "El código no es válido o ya venció. Pide uno nuevo al otro negocio.";

function generateShareCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(SHARE_CODE_LENGTH));
  // 256 is a multiple of the 32-letter alphabet, so the modulo is unbiased.
  return [...bytes].map((byte) => PAIR_CODE_ALPHABET[byte % PAIR_CODE_ALPHABET.length]).join("");
}

const audit = (db: Database, tenantId: string, userId: string, action: string, shareId: string) =>
  db.insert(auditLog).values({ id: newId(), tenantId, userId, action, entity: "catalog_share", entityId: shareId });

export interface Partner {
  shareId: string;
  tenantId: string;
  businessName: string;
  acceptedAt: Date;
}

/** Businesses with a live agreement with the tenant. Every read of another tenant's catalog starts here. */
export async function listPartners(db: Database, tenantId: string): Promise<Partner[]> {
  const rows = await db
    .select()
    .from(catalogShare)
    .where(
      and(
        or(eq(catalogShare.tenantId, tenantId), eq(catalogShare.partnerTenantId, tenantId)),
        isNotNull(catalogShare.partnerTenantId),
        isNotNull(catalogShare.acceptedAt),
        isNull(catalogShare.revokedAt),
      ),
    )
    .orderBy(asc(catalogShare.acceptedAt));
  if (rows.length === 0) return [];
  const other = (row: (typeof rows)[number]) => (row.tenantId === tenantId ? row.partnerTenantId : row.tenantId) ?? "";
  const names = await db
    .select({ tenantId: tenantSettings.tenantId, name: tenantSettings.businessName })
    .from(tenantSettings)
    .where(inArray(tenantSettings.tenantId, rows.map(other)));
  const byTenant = new Map(names.map((row) => [row.tenantId, row.name]));
  return rows.flatMap((row) => {
    const businessName = byTenant.get(other(row));
    if (!businessName || !row.acceptedAt) return [];
    return [{ shareId: row.id, tenantId: other(row), businessName, acceptedAt: row.acceptedAt }];
  });
}

export async function listShares(db: Database, tenantId: string): Promise<CatalogShare[]> {
  return (await listPartners(db, tenantId)).map(({ shareId, businessName, acceptedAt }) => ({
    id: shareId,
    businessName,
    acceptedAt: acceptedAt.toISOString(),
  }));
}

/** Creates a one-time code; the tenant's previous unused code stops working. */
export async function createInvite(db: Database, tenantId: string, userId: string): Promise<ShareInviteResponse> {
  const code = generateShareCode();
  const id = newId();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
  await db.batch([
    db
      .update(catalogShare)
      .set({ revokedAt: now, inviteCodeHash: null })
      .where(and(eq(catalogShare.tenantId, tenantId), isNull(catalogShare.acceptedAt), isNull(catalogShare.revokedAt))),
    db.insert(catalogShare).values({ id, tenantId, inviteCodeHash: await sha256Hex(code), inviteExpiresAt: expiresAt }),
    audit(db, tenantId, userId, "catalog_share_invite", id),
  ]);
  return { code, expiresAt: expiresAt.toISOString() };
}

async function findInvite(db: Database, tenantId: string, code: string) {
  const [row] = await db
    .select({ id: catalogShare.id, tenantId: catalogShare.tenantId, businessName: tenantSettings.businessName })
    .from(catalogShare)
    .innerJoin(tenantSettings, eq(tenantSettings.tenantId, catalogShare.tenantId))
    .where(
      and(
        eq(catalogShare.inviteCodeHash, await sha256Hex(code)),
        isNull(catalogShare.acceptedAt),
        isNull(catalogShare.revokedAt),
        gt(catalogShare.inviteExpiresAt, new Date()),
      ),
    );
  if (!row) fail(404, INVALID_CODE);
  if (row.tenantId === tenantId) fail(400, "Este código es de tu propio negocio. Envíalo al otro.");
  return row;
}

/** Who created the code, so the owner knows whom they are about to share with. */
export async function lookupInvite(db: Database, tenantId: string, code: string): Promise<string> {
  return (await findInvite(db, tenantId, code)).businessName;
}

export async function acceptInvite(db: Database, tenantId: string, userId: string, code: string): Promise<void> {
  const invite = await findInvite(db, tenantId, code);
  if ((await listPartners(db, tenantId)).some((partner) => partner.tenantId === invite.tenantId)) {
    fail(409, `Ya compartes tu catálogo con ${invite.businessName}.`);
  }
  const accepted = await db
    .update(catalogShare)
    .set({ partnerTenantId: tenantId, acceptedAt: new Date(), inviteCodeHash: null })
    // Guard against two businesses accepting the same code at once.
    .where(
      and(
        eq(catalogShare.id, invite.id),
        ne(catalogShare.tenantId, tenantId),
        isNull(catalogShare.acceptedAt),
        isNull(catalogShare.revokedAt),
      ),
    )
    .returning({ id: catalogShare.id });
  if (accepted.length === 0) fail(404, INVALID_CODE);
  await audit(db, tenantId, userId, "catalog_share_accept", invite.id);
}

/** Either business can end the agreement; it takes effect for both at once. */
export async function revokeShare(db: Database, tenantId: string, userId: string, shareId: string): Promise<void> {
  const revoked = await db
    .update(catalogShare)
    .set({ revokedAt: new Date(), inviteCodeHash: null })
    .where(
      and(
        eq(catalogShare.id, shareId),
        or(eq(catalogShare.tenantId, tenantId), eq(catalogShare.partnerTenantId, tenantId)),
        isNull(catalogShare.revokedAt),
      ),
    )
    .returning({ id: catalogShare.id });
  if (revoked.length === 0) fail(404, "Ese enlace ya no existe.");
  await audit(db, tenantId, userId, "catalog_share_revoke", shareId);
}
