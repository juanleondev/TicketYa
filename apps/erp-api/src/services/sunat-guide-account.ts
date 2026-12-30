import { type Database, schema } from "@ticketya/erp-db";
import { and, eq, isNull } from "drizzle-orm";
import type { GuideCredentials } from "../einvoicing/sunat/guide-rest";
import { fail } from "../lib/errors";
import { seal, unseal } from "../lib/secrets";
import type { Write } from "../lib/write";
import type { SaveSunatGuideAccountRequest, SunatGuideAccountResponse } from "../schemas/sunat-guide-account";
import type { Bindings } from "../types";
import { getCompany, lockCompany } from "./company";

const { sunatGuideAccount } = schema;
type Account = typeof sunatGuideAccount.$inferSelect;
type Reader = Pick<Database, "select">;
type Env = Pick<Bindings, "ERP_SECRETS_KEY">;
type Secrets = Pick<GuideCredentials, "clientSecret">;
type Response = SunatGuideAccountResponse["sunatGuideAccount"];

const USE = "sunat_guide_account";
const NOT_FOUND = "Todavía no registras tus credenciales de guías.";

const current = (tenantId: string) =>
  and(eq(sunatGuideAccount.tenantId, tenantId), isNull(sunatGuideAccount.deletedAt));

async function findAccount(db: Reader, tenantId: string): Promise<Account | undefined> {
  const [row] = await db.select().from(sunatGuideAccount).where(current(tenantId));
  return row;
}

/** Null when it was encrypted with another key, as in `sunat-account.ts`. */
async function readSecrets(env: Env, { tenantId, secrets }: Account): Promise<Secrets | null> {
  try {
    return await unseal<Secrets>(env, tenantId, USE, secrets);
  } catch {
    console.error("The credentials of SUNAT's service of guides do not open with ERP_SECRETS_KEY");
    return null;
  }
}

export async function getSunatGuideAccount(db: Database, env: Env, tenantId: string): Promise<Response> {
  const { ruc } = await getCompany(db, tenantId);
  const row = (await findAccount(db, tenantId)) ?? fail(404, NOT_FOUND);
  const problem = row.ruc !== ruc ? "ruc_changed" : (await readSecrets(env, row)) ? null : "unreadable";
  return { clientId: row.clientId, problem };
}

/** Replaces the credentials. The previous row stays, still encrypted. */
export async function saveSunatGuideAccount(
  w: Write,
  env: Env,
  { clientId, clientSecret }: SaveSunatGuideAccountRequest,
): Promise<Response> {
  const { tx, tenantId, audit } = w;
  const { ruc } = await lockCompany(w);
  const before = await retire(w);
  const secrets = await seal(env, tenantId, USE, { clientSecret } satisfies Secrets);
  const [row] = await tx.insert(sunatGuideAccount).values({ tenantId, ruc, clientId, secrets }).returning();
  if (!row) throw new Error("The credentials of guides were not inserted");
  await audit({
    action: before ? "sunat_guide_account.updated" : "sunat_guide_account.created",
    entity: "sunat_guide_account",
    entityId: row.id,
    before: before && forAudit(before),
    after: { ...forAudit(row), newSecret: true },
  });
  return { clientId, problem: null };
}

export async function deleteSunatGuideAccount(w: Write): Promise<void> {
  await lockCompany(w);
  const old = (await retire(w)) ?? fail(404, NOT_FOUND);
  await w.audit({
    action: "sunat_guide_account.deleted",
    entity: "sunat_guide_account",
    entityId: old.id,
    before: forAudit(old),
  });
}

async function retire({ tx, tenantId, userId }: Write): Promise<Account | undefined> {
  const [old] = await tx
    .update(sunatGuideAccount)
    .set({ deletedAt: new Date(), deletedBy: userId })
    .where(current(tenantId))
    .returning();
  return old;
}

export const currentGuideAccountId = async (db: Reader, tenantId: string): Promise<string | null> =>
  (await findAccount(db, tenantId))?.id ?? null;

/** For the queue. Null when there are none, or they have a `problem`. */
export async function openGuideCredentials(
  db: Database,
  env: Env,
  tenantId: string,
): Promise<(GuideCredentials & { id: string }) | null> {
  const row = await findAccount(db, tenantId);
  if (!row || row.ruc !== (await getCompany(db, tenantId)).ruc) return null;
  const secrets = await readSecrets(env, row);
  return secrets && { id: row.id, clientId: row.clientId, clientSecret: secrets.clientSecret };
}

/** Everything but the secret, not even encrypted. */
const forAudit = ({ id, clientId, ruc }: Account) => ({ id, clientId, ruc });
