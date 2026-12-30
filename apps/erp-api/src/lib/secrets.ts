import { Buffer } from "node:buffer";
import type { Bindings } from "../types";
import { fail } from "./errors";

/** First byte of what is saved, to be able to change the format one day. */
const VERSION = 1;
const IV_BYTES = 12;

async function importKey(env: Pick<Bindings, "ERP_SECRETS_KEY">): Promise<CryptoKey> {
  const raw = Buffer.from(env.ERP_SECRETS_KEY ?? "", "base64");
  if (raw.length !== 32) {
    console.error("ERP_SECRETS_KEY is missing or is not 32 bytes in base64");
    fail(503, "Todavía no se pueden guardar datos secretos en este entorno.");
  }
  return crypto.subtle.importKey("raw", new Uint8Array(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Never stored: a value copied to another tenant or another use does not open. */
const context = (tenantId: string, use: string) => new TextEncoder().encode(JSON.stringify([tenantId, use]));

/** Encrypts secrets to keep them in the database, whose copies and backups do not have the key. */
export async function seal(
  env: Pick<Bindings, "ERP_SECRETS_KEY">,
  tenantId: string,
  use: string,
  value: unknown,
): Promise<Buffer> {
  const key = await importKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const algorithm = { name: "AES-GCM", iv, additionalData: context(tenantId, use) };
  const encrypted = await crypto.subtle.encrypt(algorithm, key, new TextEncoder().encode(JSON.stringify(value)));
  return Buffer.concat([Buffer.from([VERSION]), iv, new Uint8Array(encrypted)]);
}

/** Opens what `seal` gave, with the same tenant and use. Throws if anything does not match. */
export async function unseal<T>(
  env: Pick<Bindings, "ERP_SECRETS_KEY">,
  tenantId: string,
  use: string,
  sealed: Uint8Array,
): Promise<T> {
  if (sealed[0] !== VERSION) throw new Error("Unknown format of an encrypted secret");
  const key = await importKey(env);
  const iv = new Uint8Array(sealed.subarray(1, 1 + IV_BYTES));
  const algorithm = { name: "AES-GCM", iv, additionalData: context(tenantId, use) };
  const text = await crypto.subtle.decrypt(algorithm, key, new Uint8Array(sealed.subarray(1 + IV_BYTES)));
  return JSON.parse(new TextDecoder().decode(text)) as T;
}
