import { buildSearchText } from "@ticketya/search";
import type { PosBootstrapResponse, SaleNoteInput, TicketSettings } from "@ticketya/shared";
import { apiErrorMessage, apiErrorStatus, parseResponse, posApi } from "../api";
import { getDeviceRegistration } from "../device";
import { photoFile } from "../image";
import { getMeta, type LocalSaleNote, localDb, setMeta } from "../local-db";
import { type OutboxStore, PushHttpError, type PushNotes, processOutbox } from "./outbox";
import { uploadPendingVouchers } from "./vouchers";

/**
 * POS sync engine: pushes the outbox of issued notes and their voucher photos,
 * then pulls bootstrap data, catalog changes and the ticket logo into Dexie. Runs are serialized;
 * a request while running schedules one more run right after.
 */

export interface SyncState {
  running: boolean;
  /** Spanish message of the last failed run, null after a clean run. */
  lastError: string | null;
  /** The server rejected the device token (re-activation needed). */
  unauthorized: boolean;
}

const CATALOG_PAGE_SIZE = 500;

let state: SyncState = { running: false, lastError: null, unauthorized: false };
const listeners = new Set<() => void>();

function setState(patch: Partial<SyncState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function subscribeSyncState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSyncState(): SyncState {
  return state;
}

/** Forgets the outcome of earlier runs, e.g. after the device was activated again. */
export function resetSyncState(): void {
  if (state.lastError !== null || state.unauthorized) setState({ lastError: null, unauthorized: false });
}

/** The note as the API expects it, without device-only fields. */
export function toSaleNoteInput(note: LocalSaleNote): SaleNoteInput {
  const { syncStatus: _status, rejectReason: _reason, syncedAt: _syncedAt, printInfo: _printInfo, ...input } = note;
  return input;
}

const dexieOutboxStore: OutboxStore = {
  async nextBatch(afterSeq, limit) {
    const entries = await localDb.outbox.where("seq").above(afterSeq).limit(limit).toArray();
    const notes = await localDb.saleNotes.bulkGet(entries.map((entry) => entry.entityId));
    return entries.map((entry, i) => {
      const note = notes[i];
      return { seq: entry.seq ?? 0, note: note ? toSaleNoteInput(note) : undefined };
    });
  },
  async markSynced(seqs, noteIds, syncedAt) {
    await localDb.transaction("rw", [localDb.saleNotes, localDb.outbox], async () => {
      await localDb.saleNotes
        .where("id")
        .anyOf(noteIds)
        .modify((note) => {
          note.syncStatus = "synced";
          note.syncedAt = syncedAt;
          delete note.rejectReason;
        });
      await localDb.outbox.bulkDelete(seqs);
    });
  },
  async markRejected(seq, noteId, reason) {
    await localDb.transaction("rw", [localDb.saleNotes, localDb.outbox], async () => {
      // Another tab may have pushed the same note first; the server stored it, so keep it synced.
      const note = await localDb.saleNotes.get(noteId);
      if (note && note.syncStatus !== "synced") {
        await localDb.saleNotes.update(noteId, { syncStatus: "rejected", rejectReason: reason });
      }
      await localDb.outbox.delete(seq);
    });
  },
  async markFailed(seqs) {
    await localDb.outbox
      .where("seq")
      .anyOf(seqs)
      .modify((entry) => {
        entry.attempts += 1;
      });
  },
  async drop(seqs) {
    await localDb.outbox.bulkDelete(seqs);
  },
};

const pushNotes: PushNotes = async (notes) => {
  try {
    return await parseResponse(posApi().api.v1.pos["sale-notes"].$post({ json: { saleNotes: notes } }));
  } catch (error) {
    const status = apiErrorStatus(error);
    if (status !== undefined) throw new PushHttpError(status, apiErrorMessage(error));
    throw error;
  }
};

async function uploadVoucher(id: string, blob: Blob): Promise<void> {
  await parseResponse(posApi().api.v1.pos.vouchers[":id"].$put({ param: { id }, form: { file: photoFile(blob, id) } }));
}

async function pullBootstrap(): Promise<Omit<PosBootstrapResponse, "sellers" | "paymentMethods">> {
  const { sellers, paymentMethods, ...bootstrap } = await parseResponse(posApi().api.v1.pos.bootstrap.$get());
  await localDb.transaction("rw", [localDb.meta, localDb.sellers, localDb.paymentMethods], async () => {
    await localDb.sellers.clear();
    await localDb.sellers.bulkPut(sellers);
    await localDb.paymentMethods.clear();
    await localDb.paymentMethods.bulkPut(paymentMethods);
    await setMeta("bootstrap", bootstrap);
  });
  return bootstrap;
}

/** Pulls catalog changes since the stored cursor. Deleted products are dropped from the device. */
async function pullCatalog(): Promise<void> {
  let cursor = (await getMeta("catalogCursor")) ?? 0;
  for (;;) {
    const page = await parseResponse(
      posApi().api.v1.pos.catalog.$get({ query: { cursor: String(cursor), limit: String(CATALOG_PAGE_SIZE) } }),
    );
    await localDb.transaction("rw", [localDb.products, localDb.meta], async () => {
      const kept = page.products.filter((p) => !p.deleted).map((p) => ({ ...p, searchText: buildSearchText(p) }));
      const removed = page.products.filter((p) => p.deleted).map((p) => p.id);
      if (kept.length > 0) await localDb.products.bulkPut(kept);
      if (removed.length > 0) await localDb.products.bulkDelete(removed);
      await setMeta("catalogCursor", page.cursor);
    });
    if (!page.hasMore || page.cursor <= cursor) return;
    cursor = page.cursor;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Caches the logo as a data URL so tickets print it offline; re-downloads when `logoVersion` changes. */
async function syncLogo(settings: TicketSettings): Promise<void> {
  if (!settings.hasLogo || !settings.logoVersion) {
    await localDb.meta.delete("logo");
    return;
  }
  const cached = await getMeta("logo");
  if (cached?.version === settings.logoVersion) return;
  const response = await posApi().api.v1.files.logo.$get();
  // Keep the previous logo when the download fails.
  if (!response.ok) return;
  const dataUrl = await blobToDataUrl(await response.blob());
  await setMeta("logo", { version: settings.logoVersion, dataUrl });
}

function errorStatus(error: unknown): number | undefined {
  return error instanceof PushHttpError ? error.status : apiErrorStatus(error);
}

function errorMessage(error: unknown): string {
  return error instanceof PushHttpError ? error.message : apiErrorMessage(error, "No se pudo sincronizar.");
}

/**
 * Runs `task` while holding a lock shared by every tab and installed PWA
 * window of this origin, so two of them never push the same outbox at once
 * (the `online` and `visibilitychange` events fire in all of them together).
 */
function withSyncLock(task: () => Promise<void>): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.locks) return task();
  return navigator.locks.request("ticketya-sync", task);
}

async function syncOnce(): Promise<void> {
  const device = await getDeviceRegistration();
  if (!device) return;
  if (typeof navigator !== "undefined" && !navigator.onLine) return;
  setState({ running: true });
  let firstError: unknown = null;
  try {
    // A failed push (e.g. server error) must not stop the device from receiving catalog updates.
    try {
      await processOutbox(dexieOutboxStore, pushNotes, { registerId: device.registerId });
    } catch (error) {
      if (errorStatus(error) === 401) throw error;
      firstError = error;
    }
    try {
      await uploadPendingVouchers(uploadVoucher);
    } catch (error) {
      if (errorStatus(error) === 401) throw error;
      firstError ??= error;
    }
    const bootstrap = await pullBootstrap();
    await pullCatalog();
    await syncLogo(bootstrap.settings).catch((error) => console.warn("Logo download failed", error));
    await setMeta("lastSyncAt", new Date().toISOString());
  } catch (error) {
    firstError ??= error;
  }
  setState({
    running: false,
    lastError: firstError ? errorMessage(firstError) : null,
    unauthorized: firstError !== null && errorStatus(firstError) === 401,
  });
}

let inFlight: Promise<void> | null = null;
let rerun = false;

/** Runs a full sync; resolves when it (and any run requested meanwhile) is done. Never rejects. */
export function runSync(): Promise<void> {
  if (inFlight) {
    rerun = true;
    return inFlight;
  }
  inFlight = (async () => {
    do {
      rerun = false;
      await withSyncLock(syncOnce).catch((error) => setState({ running: false, lastError: errorMessage(error) }));
    } while (rerun);
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}
