import { z } from "zod";

/** Cashier PIN: 4 to 6 digits. */
export const pinSchema = z.string().regex(/^\d{4,6}$/, "PIN must be 4 to 6 digits");

export const PIN_HASH_ITERATIONS = 20_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;
// Bounds for iterations read from a stored hash, so a tampered value cannot hang the device.
const MIN_ITERATIONS = 1_000;
const MAX_ITERATIONS = 1_000_000;

const encoder = new TextEncoder();

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function derive(pin: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, HASH_BITS);
  return new Uint8Array(bits);
}

/**
 * Hashes a cashier PIN as `pbkdf2$<iterations>$<saltBase64>$<hashBase64>`.
 * WebCrypto only, so the same code runs in Workers, browsers and Node, and
 * registered devices can verify PINs offline.
 */
export async function hashPin(pin: string): Promise<string> {
  pinSchema.parse(pin);
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await derive(pin, salt, PIN_HASH_ITERATIONS);
  return `pbkdf2$${PIN_HASH_ITERATIONS}$${toBase64(salt)}$${toBase64(hash)}`;
}

/** Returns false for a wrong PIN or a malformed hash; never throws. */
export async function verifyPin(pin: string, encoded: string): Promise<boolean> {
  if (!pinSchema.safeParse(pin).success) return false;
  const [scheme, iterationsText, saltText, hashText, ...rest] = encoded.split("$");
  if (scheme !== "pbkdf2" || !iterationsText || !saltText || !hashText || rest.length > 0) return false;
  const iterations = Number(iterationsText);
  if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) return false;

  let salt: Uint8Array<ArrayBuffer>;
  let expected: Uint8Array;
  try {
    salt = fromBase64(saltText);
    expected = fromBase64(hashText);
  } catch {
    return false;
  }

  const actual = await derive(pin, salt, iterations);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= (actual[i] ?? 0) ^ (expected[i] ?? 0);
  return diff === 0;
}
