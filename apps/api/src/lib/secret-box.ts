/**
 * Encryption at rest for third-party credentials (AES-256-GCM). The key is
 * derived from `BETTER_AUTH_SECRET` with HKDF, so there is no extra secret to
 * manage; rotating that secret means entering the credentials again.
 */
const encoder = new TextEncoder();
const PREFIX = "v1";

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

async function deriveKey(secret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode("ticketya/connector-credentials") },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** `context` (e.g. the tenant id) is authenticated: the value cannot be reused elsewhere. */
export async function encryptSecret(secret: string, context: string, plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(context) },
    await deriveKey(secret),
    encoder.encode(plaintext),
  );
  return [PREFIX, toBase64(iv), toBase64(new Uint8Array(data))].join(".");
}

/** Null when the value is malformed or was encrypted with another secret or context. */
export async function decryptSecret(secret: string, context: string, value: string): Promise<string | null> {
  const [prefix, iv, data] = value.split(".");
  if (prefix !== PREFIX || !iv || !data) return null;
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(iv), additionalData: encoder.encode(context) },
      await deriveKey(secret),
      fromBase64(data),
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    return null;
  }
}
