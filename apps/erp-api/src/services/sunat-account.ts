import { Buffer } from "node:buffer";
import { type Database, schema } from "@ticketya/erp-db";
import { and, eq, isNull } from "drizzle-orm";
import { InvalidCertificateError, readCertificate, type SigningCertificate } from "../einvoicing/sunat/certificate";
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
type Secrets = { solPassword: string; privateKey: string; certificate: string };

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

function problemOf({ validFrom, validTo, ruc }: Account, companyRuc: string) {
  const now = new Date();
  if (ruc !== companyRuc) return "ruc_changed";
  if (now < validFrom) return "not_yet_valid";
  return now > validTo ? "expired" : null;
}

function toResponse(row: Account, companyRuc: string): SunatAccountResponse["sunatAccount"] {
  const { solUser, validFrom, validTo, namesRuc } = row;
  const certificate = { validFrom: validFrom.toISOString(), validTo: validTo.toISOString(), namesRuc };
  return { solUser, certificate, problem: problemOf(row, companyRuc) };
}

export async function getSunatAccount(db: Database, tenantId: string) {
  const { ruc } = await getCompany(db, tenantId);
  return toResponse((await findAccount(db, tenantId)) ?? fail(404, NOT_FOUND), ruc);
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
  return opened;
}

/** Replaces the account. The previous row stays, still encrypted. */
export async function saveSunatAccount(
  w: Write,
  env: Env,
  { sol }: SaveSunatAccountRequest,
  opened: SigningCertificate | null,
) {
  const { tx, tenantId, audit } = w;
  const { ruc } = await lockCompany(w);
  const before = await findAccount(tx, tenantId);
  if (!before && !(sol && opened)) fail(400, "Registra tu certificado y tu usuario SOL.");
  if (opened?.rucs.length && !opened.rucs.includes(ruc)) fail(400, "El certificado es de otro RUC.");
  if (!opened && before && before.ruc !== ruc) fail(400, "Cambiaste el RUC de tu empresa: sube su certificado.");

  const old = before && (!sol || !opened) ? await unseal<Secrets>(env, tenantId, USE, before.secrets) : undefined;
  const secrets = {
    ...old,
    ...(sol && { solPassword: sol.password }),
    ...(opened && { privateKey: toBase64(opened.privateKey), certificate: toBase64(opened.certificate) }),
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
    after: { ...forAudit(row), newPassword: !!sol, newCertificate: !!opened },
  });
  return toResponse(row, ruc);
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
export async function openSunatAccount(db: Database, env: Env, tenantId: string): Promise<SunatAccount | null> {
  const row = await findAccount(db, tenantId);
  if (!row || problemOf(row, (await getCompany(db, tenantId)).ruc)) return null;
  const { solPassword, privateKey, certificate } = await unseal<Secrets>(env, tenantId, USE, row.secrets);
  const { ruc, solUser, validFrom, validTo } = row;
  return {
    login: { ruc, user: solUser, password: solPassword },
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
