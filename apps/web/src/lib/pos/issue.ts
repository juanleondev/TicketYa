import Dexie from "dexie";
import { getMeta, type LocalSaleNote, localDb, type SaleNotePrintInfo, setMeta } from "../local-db";
import type { SaleNoteDraft } from "./cart";
import { nextSaleNoteNumber } from "./numbering";

/**
 * Stores an issued note with the next number of its series and queues it
 * for sync, all in one Dexie transaction so two quick sales (or two tabs)
 * can never take the same number. Voucher photos taken on the register are
 * attached to the note in the same transaction. Works offline.
 *
 * Fails when another register was activated in another window: this one's last number is no longer
 * here, and the server keeps a sale with a repeated number apart until an administrator decides.
 */
export async function issueSaleNote(draft: SaleNoteDraft, printInfo: SaleNotePrintInfo): Promise<LocalSaleNote> {
  return localDb.transaction("rw", [localDb.saleNotes, localDb.outbox, localDb.meta, localDb.vouchers], async () => {
    const [localLast, bootstrap, device, highest] = await Promise.all([
      getMeta("lastNumber"),
      getMeta("bootstrap"),
      getMeta("device"),
      localDb.saleNotes
        .where("[series+number]")
        .between([draft.series, Dexie.minKey], [draft.series, Dexie.maxKey])
        .last(),
    ]);
    if (device?.registerId !== draft.registerId) throw new Error("Another register is active in this browser");
    const number = nextSaleNoteNumber([
      localLast,
      highest?.number,
      bootstrap?.register.series === draft.series ? bootstrap.register.lastNumber : undefined,
      device?.series === draft.series ? device.lastNumber : undefined,
    ]);
    const note: LocalSaleNote = { ...draft, number, syncStatus: "pending", printInfo };
    await localDb.saleNotes.add(note);
    await localDb.outbox.add({
      type: "sale_note.push",
      entityId: note.id,
      createdAt: new Date().toISOString(),
      attempts: 0,
    });
    await setMeta("lastNumber", number);
    // Photos taken on this register are uploaded only once a note uses them.
    const voucherIds = draft.payments.flatMap((payment) => (payment.voucherId ? [payment.voucherId] : []));
    if (voucherIds.length > 0) await localDb.vouchers.where("id").anyOf(voucherIds).modify({ saleNoteId: note.id });
    return note;
  });
}
