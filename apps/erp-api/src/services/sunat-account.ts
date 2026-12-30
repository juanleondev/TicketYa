import { Buffer } from "node:buffer";
import { type Database, schema } from "@ticketya/erp-db";
import { and, eq, isNull } from "drizzle-orm";
import { InvalidCertificateError, readCertificate, type SigningCertificate } from "../einvoicing/sunat/certificate";
import type { GuideCredentials } from "../einvoicing/sunat/guide-rest";
import type { SunatAccount } from "../einvoicing/sunat/provider";
import { fail } from "../lib/errors";
import { seal, unseal } from "../lib/secrets";
import type { Write } from "../lib/write";
import type { SaveSunatAccountRequest, SunatAccountResponse } from "../schemas/sunat-account";
import type { Bindings } from "../types";
import { getCompany, lockCompany } from "./company";

const { sunatAccount } = schema;
type Account = typeof sunatAccount.$inferSelect;
type Reader = Pick<Database, "select">;
type Env = Pick<Bindings, "ERP_SECRETS_KEY">;

const USE = "sunat_account";
const NOT_FOUND = "Todavía no registras tu certificado ni tu usuario SOL.";

/** What goes encrypted. Binary values in base64. */
type Secrets = { solPassword: string; privateKey: string; certificate: string; guides?: GuideCredentials };

const WRONG_CERTIFICATE = {
  password: "La contraseña no abre el certificado.",
  file: "El archivo no es un certificado válido. Debe ser .pfx o .p12.",
  key: "El archivo no trae la clave privada del certificado.",
};

const current = (tenantId: string) => and(eq(sunatAccount.tenantId, tenantId), isNull(sunatAccount.deletedAt));

async function findAccount(db: Reader, tenantId: string): Promise<Account | undefined> {
  const [row] = await db.select().from(sunatAccount).where(current(tenantId));
  return row;
}

type Problem = SunatAccountResponse["sunatAccount"]["problem"];

/** Null when it was encrypted with another key: the key was lost, or the database is a copy of another environment. */
async function readSecrets(env: Env, { tenantId, secrets }: Account): Promise<Secrets | null> {
  try {
    return await unseal<Secrets>(env, tenantId, USE, secrets);
  } catch {
    console.error("The secrets of a SUNAT account do not open with ERP_SECRETS_KEY");
    return null;
  }
}

function problemOf({ validTo, ruc }: Account, companyRuc: string, secrets: Secrets | null): Problem {
  if (ruc !== companyRuc) return "ruc_changed";
  if (!secrets) return "unreadable";
  return validTo < new Date() ? "expired" : null;
}

function toResponse(row: Account, secrets: Secrets | null, companyRuc: string): SunatAccountResponse["sunatAccount"] {
  const { solUser, validFrom, validTo, namesRuc } = row;
  const certificate = { validFrom: validFrom.toISOString(), validTo: validTo.toISOString(), namesRuc };
  const guides = secrets?.guides ? { clientId: secrets.guides.clientId } : null;
  return { solUser, certificate, guides, problem: problemOf(row, companyRuc, secrets) };
}

export async function getSunatAccount(db: Database, env: Env, tenantId: string) {
  const { ruc } = await getCompany(db, tenantId);
  const row = (await findAccount(db, tenantId)) ?? fail(404, NOT_FOUND);
  return toResponse(row, await readSecrets(env, row), ruc);
}

/** Opens the uploaded file. Slow, so do it once and before the transaction. */
export function openCertificate({ certificate }: SaveSunatAccountRequest): SigningCertificate | null {
  if (!certificate) return null;
  let opened: SigningCertificate;
  try {
    opened = readCertificate(Buffer.from(certificate.data, "base64"), certificate.password);
  } catch (error) {
    if (error instanceof InvalidCertificateError) fail(400, WRONG_CERTIFICATE[error.reason]);
    throw error;
  }
  if (opened.validTo < new Date()) fail(400, "El certificado ya venció.");
  // It would replace one that may still work.
  if (opened.validFrom > new Date()) fail(400, "El certificado todavía no empieza a valer. Súbelo cuando empiece.");
  return opened;
}

/** Replaces the account. The previous row stays, still encrypted. */
export async function saveSunatAccount(
  w: Write,
  env: Env,
  { sol, guides }: SaveSunatAccountRequest,
  opened: SigningCertificate | null,
) {
  const { tx, tenantId, audit } = w;
  const { ruc } = await lockCompany(w);
  const before = await findAccount(tx, tenantId);
  if (!before && !(sol && opened)) fail(400, "Registra tu certificado y tu usuario SOL.");
  if (opened?.rucs.length && !opened.rucs.includes(ruc)) fail(400, "El certificado es de otro RUC.");
  if (sol?.user.startsWith(ruc)) fail(400, "Escribe el usuario SOL sin el RUC.");
  // Those of another RUC are not kept, not even the ones of guides.
  const old = before?.ruc === ruc ? await readSecrets(env, before) : null;
  if (before && !(sol && opened)) {
    if (before.ruc !== ruc) fail(400, "Cambiaste el RUC de tu empresa: registra su certificado y su usuario SOL.");
    if (!old) fail(400, "No se pueden leer los datos guardados: registra otra vez tu certificado y tu usuario SOL.");
  }
  const secrets = {
    ...old,
    ...(sol && { solPassword: sol.password }),
    ...(opened && { privateKey: toBase64(opened.privateKey), certificate: toBase64(opened.certificate) }),
    ...(guides && { guides }),
  } as Secrets;
  const about = opened
    ? { validFrom: opened.validFrom, validTo: opened.validTo, namesRuc: opened.rucs.length > 0 }
    : (before ?? fail(400, NOT_FOUND));

  if (before) await retire(w);
  const [row] = await tx
    .insert(sunatAccount)
    .values({
      tenantId,
      ruc,
      solUser: sol?.user ?? before?.solUser ?? "",
      secrets: await seal(env, tenantId, USE, secrets),
      validFrom: about.validFrom,
      validTo: about.validTo,
      namesRuc: about.namesRuc,
    })
    .returning();
  if (!row) throw new Error("The SUNAT account was not inserted");
  await audit({
    action: before ? "sunat_account.updated" : "sunat_account.created",
    entity: "sunat_account",
    entityId: row.id,
    before: before && forAudit(before),
    after: { ...forAudit(row), newPassword: !!sol, newCertificate: !!opened, newGuideCredentials: !!guides },
  });
  return toResponse(row, secrets, ruc);
}

export async function deleteSunatAccount(w: Write): Promise<void> {
  await lockCompany(w);
  const old = (await retire(w)) ?? fail(404, NOT_FOUND);
  await w.audit({ action: "sunat_account.deleted", entity: "sunat_account", entityId: old.id, before: forAudit(old) });
}

async function retire({ tx, tenantId, userId }: Write): Promise<Account | undefined> {
  const [old] = await tx
    .update(sunatAccount)
    .set({ deletedAt: new Date(), deletedBy: userId })
    .where(current(tenantId))
    .returning();
  return old;
}

/** For the queue, to sign and send. Null when there is none, or it has a `problem`. */
export async function openSunatAccount(
  db: Database,
  env: Env,
  tenantId: string,
): Promise<(SunatAccount & { id: string; guides: GuideCredentials | null }) | null> {
  const row = await findAccount(db, tenantId);
  if (!row) return null;
  const secrets = await readSecrets(env, row);
  if (!secrets || problemOf(row, (await getCompany(db, tenantId)).ruc, secrets)) return null;
  const { solPassword, privateKey, certificate, guides = null } = secrets;
  const { ruc, solUser, validFrom, validTo } = row;
  return {
    id: row.id,
    login: { ruc, user: solUser, password: solPassword },
    guides,
    certificate: {
      privateKey: fromBase64(privateKey),
      certificate: fromBase64(certificate),
      validFrom,
      validTo,
      rucs: row.namesRuc ? [ruc] : [],
    },
  };
}

/** Everything but the secrets, not even encrypted. */
const forAudit = ({ id, solUser, ruc, namesRuc, validFrom, validTo }: Account) => ({
  id,
  solUser,
  ruc,
  namesRuc,
  validFrom,
  validTo,
});

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const fromBase64 = (value: string) => new Uint8Array(Buffer.from(value, "base64"));
