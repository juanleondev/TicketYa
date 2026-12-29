import { schema, type Transaction } from "@ticketya/erp-db";
import { and, eq } from "drizzle-orm";
import { fail } from "./errors";

const { idempotencyKey } = schema;

export interface IdempotentRequest {
  tenantId: string;
  key: string;
  /** Hash of everything that identifies the request. */
  requestHash: string;
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Runs `run` once per key and returns the saved result to repetitions. The key is saved in the
 * same transaction as the changes, so a failed request leaves no key and can be retried. A
 * repetition that arrives while the first is running waits for it on the unique index.
 */
export async function runOnce<T>(
  tx: Transaction,
  request: IdempotentRequest,
  run: () => Promise<T>,
): Promise<{ result: T; replayed: boolean }> {
  const [created] = await tx
    .insert(idempotencyKey)
    .values(request)
    .onConflictDoNothing()
    .returning({ id: idempotencyKey.id });
  if (!created) {
    const [saved] = await tx
      .select()
      .from(idempotencyKey)
      .where(and(eq(idempotencyKey.tenantId, request.tenantId), eq(idempotencyKey.key, request.key)));
    if (saved?.requestHash !== request.requestHash) {
      fail(422, "Esta clave de operación ya se usó con otros datos.");
    }
    return { result: (saved.response as { result: T }).result, replayed: true };
  }
  const result = await run();
  // Inside an object: a result may be undefined, or a string that looks like a number.
  await tx.update(idempotencyKey).set({ response: { result } }).where(eq(idempotencyKey.id, created.id));
  return { result, replayed: false };
}
