import { sha256 } from "./idempotency";

/** Throws unless the caller has the secret shared with TicketYa. Any Worker of the account could declare the binding. */
export async function checkServiceSecret(expected: string | undefined, given: unknown): Promise<void> {
  if (!expected) throw new Error("ERP_SERVICE_SECRET is not set");
  const [a, b] = await Promise.all([sha256(expected), sha256(String(given))]);
  let difference = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  if (difference !== 0) throw new Error("Wrong ERP_SERVICE_SECRET");
}
