import Dexie from "dexie";
import { getMeta, type LocalSaleNote, localDb, type SaleNotePrintInfo, setMeta } from "../local-db";
import type { SaleNoteDraft } from "./cart";
import { nextSaleNoteNumber } from "./numbering";

/**
 * Stores an issued note with the next number of its series and queues it
 * for sync, all in one Dexie transaction so two quick sales (or two tabs)
 * can never take the same number. Works offline.
 */
export async function issueSaleNote(draft: SaleNoteDraft, printInfo: SaleNotePrintInfo): Promise<LocalSaleNote> {
  return localDb.transaction("rw", [localDb.saleNotes, localDb.outbox, localDb.meta], async () => {
    const [localLast, bootstrap, device, highest] = await Promise.all([
      getMeta("lastNumber"),
      getMeta("bootstrap"),
      getMeta("device"),
      localDb.saleNotes
        .where("[series+number]")
        .between([draft.series, Dexie.minKey], [draft.series, Dexie.maxKey])
        .last(),
    ]);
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
    return note;
  });
}
