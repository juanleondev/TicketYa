import { newId, type PaymentMethod } from "@ticketya/shared";
import { apiErrorStatus } from "../api";
import { type LocalSaleNote, type LocalVoucher, localDb } from "../local-db";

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

export type OfRegister = (record: { registerId: string }) => boolean;

/** Photos of issued notes that are not on the server yet, with the note: its register is the photo's too. */
export async function unsentVouchers(ofRegister: OfRegister): Promise<{ id: string; note: LocalSaleNote }[]> {
  const vouchers = await localDb.vouchers.filter((voucher) => voucher.saleNoteId !== undefined).toArray();
  const notes = await localDb.saleNotes.bulkGet(vouchers.map(({ saleNoteId }) => saleNoteId ?? ""));
  return vouchers.flatMap(({ id }, i) => {
    const note = notes[i];
    return note && ofRegister(note) ? [{ id, note }] : [];
  });
}

/**
 * Uploads the photos of the notes a register issued, oldest first, and forgets each one once
 * the server has it. One that the server refuses stays here and stops no other; any other failure
 * ends the run. The photos of another register wait until it is activated again: the token decides
 * whose they are.
 */
export async function uploadPendingVouchers(
  registerId: string,
  upload: (id: string, blob: Blob) => Promise<void>,
): Promise<void> {
  const own = new Set((await unsentVouchers((note) => note.registerId === registerId)).map(({ id }) => id));
  const vouchers = await localDb.vouchers.orderBy("createdAt").toArray();
  const plan = planVoucherSync(vouchers);
  if (plan.discard.length > 0) await localDb.vouchers.bulkDelete(plan.discard);
  let refused: unknown;
  for (const id of plan.upload) {
    const voucher = vouchers.find((v) => v.id === id);
    if (!voucher || !own.has(id)) continue;
    try {
      await upload(voucher.id, voucher.blob);
    } catch (error) {
      const status = apiErrorStatus(error);
      if (status !== 400 && status !== 409) throw error;
      refused ??= error;
      continue;
    }
    await localDb.vouchers.delete(voucher.id);
  }
  if (refused) throw refused;
}
