import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";
import type { Bindings } from "../types";
import { fail } from "./errors";

/** First byte of what is saved, to be able to change the format one day. */
const VERSION = 1;
const IV_BYTES = 12;

function readKey(env: Pick<Bindings, "ERP_SECRETS_KEY">) {
  const raw = Buffer.from(env.ERP_SECRETS_KEY ?? "", "base64");
  if (raw.length !== 32) {
    console.error("ERP_SECRETS_KEY is missing or is not 32 bytes in base64");
    fail(503, "Todavía no se pueden guardar datos secretos en este entorno.");
  }
  return new Uint8Array(raw);
}

const importKey = (env: Pick<Bindings, "ERP_SECRETS_KEY">) =>
  crypto.subtle.importKey("raw", readKey(env), "AES-GCM", false, ["encrypt", "decrypt"]);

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

/** Half of a token is random and the other half is its signature, so 128 bits each. */
const TOKEN_HALF = 16;

async function sign(env: Pick<Bindings, "ERP_SECRETS_KEY">, use: string, random: Uint8Array): Promise<Buffer> {
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("raw", readKey(env), algorithm, false, ["sign"]);
  const text = Buffer.concat([Buffer.from(`${use}:`), random]);
  return Buffer.from(await crypto.subtle.sign("HMAC", key, text)).subarray(0, TOKEN_HALF);
}

/** 43 characters for an address, which nobody can guess and `isOurToken` recognizes without the database. */
export async function newToken(env: Pick<Bindings, "ERP_SECRETS_KEY">, use: string): Promise<string> {
  const random = crypto.getRandomValues(new Uint8Array(TOKEN_HALF));
  return Buffer.concat([random, await sign(env, use, random)]).toString("base64url");
}

/** Whether we made it. It may have been turned off since: that is in the database. */
export async function isOurToken(env: Pick<Bindings, "ERP_SECRETS_KEY">, use: string, token: string): Promise<boolean> {
  const bytes = Buffer.from(token, "base64url");
  // Only as it was written: the last character has bits that decoding ignores.
  if (bytes.length !== 2 * TOKEN_HALF || bytes.toString("base64url") !== token) return false;
  return timingSafeEqual(await sign(env, use, bytes.subarray(0, TOKEN_HALF)), bytes.subarray(TOKEN_HALF));
}
