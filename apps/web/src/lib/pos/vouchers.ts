import { newId, type PaymentMethod } from "@ticketya/shared";
import { type LocalVoucher, localDb } from "../local-db";

/** Photos never attached to a note (sale cancelled, tab closed) are dropped after this long. */
export const UNATTACHED_VOUCHER_TTL_MS = 24 * 60 * 60 * 1000;

/** Payment methods whose proof is a screen the customer shows: Yape, Plin, transfers. */
export function acceptsVoucher(method: Pick<PaymentMethod, "kind"> | undefined): boolean {
  return method?.kind === "wallet" || method?.kind === "transfer";
}

/** Which stored photos to upload (attached to an issued note) and which to drop (stale, unattached). */
export function planVoucherSync(
  vouchers: readonly Pick<LocalVoucher, "id" | "createdAt" | "saleNoteId">[],
  now = new Date(),
): { upload: string[]; discard: string[] } {
  const upload: string[] = [];
  const discard: string[] = [];
  for (const voucher of vouchers) {
    const age = now.getTime() - new Date(voucher.createdAt).getTime();
    if (voucher.saleNoteId) upload.push(voucher.id);
    else if (age > UNATTACHED_VOUCHER_TTL_MS) discard.push(voucher.id);
  }
  return { upload, discard };
}

/** Keeps a photo taken on this register until a note uses it and the sync engine uploads it. */
export async function saveLocalVoucher(blob: Blob): Promise<string> {
  const id = newId();
  await localDb.vouchers.add({ id, blob, createdAt: new Date().toISOString() });
  return id;
}

/** Drops local photos that no issued note uses (e.g. the seller removed it or cancelled the sale). */
export async function discardUnattachedVouchers(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await localDb.vouchers
    .where("id")
    .anyOf([...ids])
    .filter((voucher) => !voucher.saleNoteId)
    .delete();
}

/**
 * Uploads the photos of issued notes, oldest first, and forgets each one once
 * the server has it. Stops at the first failure so the rest wait for the next sync.
 */
export async function uploadPendingVouchers(upload: (id: string, blob: Blob) => Promise<void>): Promise<void> {
  const vouchers = await localDb.vouchers.orderBy("createdAt").toArray();
  const plan = planVoucherSync(vouchers);
  if (plan.discard.length > 0) await localDb.vouchers.bulkDelete(plan.discard);
  for (const id of plan.upload) {
    const voucher = vouchers.find((v) => v.id === id);
    if (!voucher) continue;
    await upload(voucher.id, voucher.blob);
    await localDb.vouchers.delete(voucher.id);
  }
}
