import { buildSearchText } from "@ticketya/search";
import type {
  CashMovementInput,
  PosBootstrapResponse,
  SaleNoteInput,
  SyncPushResponse,
  TicketSettings,
} from "@ticketya/shared";
import type { EntityTable, IDType } from "dexie";
import { apiErrorMessage, apiErrorStatus, createPosApi, parseResponse } from "../api";
import { getDeviceRegistration } from "../device";
import { photoFile } from "../image";
import {
  type DeviceRegistration,
  getMeta,
  type LocalCashMovement,
  type LocalSaleNote,
  type LocalSyncStatus,
  localDb,
  type OutboxEntry,
  setMeta,
} from "../local-db";
import { type OutboxRecord, type OutboxStore, PushHttpError, type PushRecords, processOutbox } from "./outbox";
import { getUnsent, unsentTotal } from "./unsent";
import { uploadPendingVouchers } from "./vouchers";

/**
 * POS sync engine: pushes the outbox (issued notes, then cash movements) and the voucher photos,
 * then pulls bootstrap data, catalog changes and the ticket logo into Dexie. Runs are serialized;
 * a request while running schedules one more run right after.
 *
 * Each run belongs to the device registration it started with: it sends everything with that token, and
 * once another one is activated it saves nothing more over it (see `isCurrent`).
 */

type PosApi = ReturnType<typeof createPosApi>;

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

/** The movement as the API expects it, without device-only fields. */
export function toCashMovementInput(movement: LocalCashMovement): CashMovementInput {
  const {
    syncStatus: _status,
    rejectReason: _reason,
    syncedAt: _syncedAt,
    sellerName: _sellerName,
    ...input
  } = movement;
  return input;
}

/** Device-side record that goes through the outbox. */
interface SyncedRecord {
  id: string;
  syncStatus: LocalSyncStatus;
  rejectReason?: string;
  syncedAt?: string;
}

/** Outbox store over the entries of one `type`, whose records live in `table`. */
function dexieOutboxStore<L extends SyncedRecord, T extends OutboxRecord>(
  type: OutboxEntry["type"],
  table: EntityTable<L, "id">,
  toInput: (record: L) => T,
): OutboxStore<T> {
  return {
    async nextBatch(afterSeq, limit) {
      const entries = await localDb.outbox
        .where("seq")
        .above(afterSeq)
        .filter((entry) => entry.type === type)
        .limit(limit)
        .toArray();
      // Every outboxed record has a string id; TypeScript cannot see that through the generic `L`.
      const records = await table.bulkGet(entries.map((entry) => entry.entityId as IDType<L, "id">));
      return entries.map((entry, i) => {
        const record = records[i];
        return { seq: entry.seq ?? 0, record: record ? toInput(record) : undefined };
      });
    },
    async markSynced(seqs, ids, syncedAt) {
      await localDb.transaction("rw", [table, localDb.outbox], async () => {
        await table
          .where("id")
          .anyOf(ids)
          .modify((record) => {
            record.syncStatus = "synced";
            record.syncedAt = syncedAt;
            delete record.rejectReason;
          });
        await localDb.outbox.bulkDelete(seqs);
      });
    },
    async markRejected(seq, id, reason) {
      await localDb.transaction("rw", [table, localDb.outbox], async () => {
        // Another tab may have pushed the same record first; the server stored it, so keep it synced.
        await table
          .where("id")
          .equals(id)
          .modify((record) => {
            if (record.syncStatus === "synced") return;
            record.syncStatus = "rejected";
            record.rejectReason = reason;
          });
        await localDb.outbox.delete(seq);
      });
    },
    async markHeld(id, discarded) {
      const status = discarded ? "discarded" : "held";
      await table
        .where("id")
        .equals(id)
        .filter((record) => record.syncStatus !== "synced" && record.syncStatus !== status)
        .modify((record) => {
          record.syncStatus = status;
          delete record.rejectReason;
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
}

const saleNoteOutbox = dexieOutboxStore("sale_note.push", localDb.saleNotes, toSaleNoteInput);
const cashMovementOutbox = dexieOutboxStore("cash_movement.push", localDb.cashMovements, toCashMovementInput);

/** Turns API errors into `PushHttpError` so `processOutbox` can tell a 400 from a network failure. */
async function asPushResponse(request: () => Promise<SyncPushResponse>): Promise<SyncPushResponse> {
  try {
    return await request();
  } catch (error) {
    const status = apiErrorStatus(error);
    if (status !== undefined) throw new PushHttpError(status, apiErrorMessage(error));
    throw error;
  }
}

const pushSaleNotes =
  (api: PosApi): PushRecords<SaleNoteInput> =>
  (saleNotes) =>
    asPushResponse(() => parseResponse(api.api.v1.pos["sale-notes"].$post({ json: { saleNotes } })));

const pushCashMovements =
  (api: PosApi): PushRecords<CashMovementInput> =>
  (cashMovements) =>
    asPushResponse(() => parseResponse(api.api.v1.pos["cash-movements"].$post({ json: { cashMovements } })));

const uploadVoucher = (api: PosApi) => async (id: string, blob: Blob) => {
  await parseResponse(api.api.v1.pos.vouchers[":id"].$put({ param: { id }, form: { file: photoFile(blob, id) } }));
};

/** Whether the browser still has the registration a run started with. Inside the transaction that depends on it. */
async function isCurrent(device: DeviceRegistration): Promise<boolean> {
  return (await getMeta("device"))?.token === device.token;
}

/** Changes `meta` for a registration, unless another one was activated meanwhile. */
function saveMeta(device: DeviceRegistration, save: () => Promise<void>): Promise<void> {
  return localDb.transaction("rw", localDb.meta, async () => {
    if (await isCurrent(device)) await save();
  });
}

/** Null when another registration was activated meanwhile: nothing is saved. */
async function pullBootstrap(
  api: PosApi,
  device: DeviceRegistration,
): Promise<Omit<PosBootstrapResponse, "sellers" | "paymentMethods"> | null> {
  const requestedAt = new Date().toISOString();
  const unsent = unsentTotal(await getUnsent((record) => record.registerId === device.registerId));
  const { sellers, paymentMethods, ...bootstrap } = await parseResponse(
    api.api.v1.pos.bootstrap.$get({ query: { unsent: String(unsent) } }),
  );
  return localDb.transaction("rw", [localDb.meta, localDb.sellers, localDb.paymentMethods], async () => {
    if (!(await isCurrent(device))) return null;
    await localDb.sellers.clear();
    await localDb.sellers.bulkPut(sellers);
    await localDb.paymentMethods.clear();
    await localDb.paymentMethods.bulkPut(paymentMethods);
    await setMeta("bootstrap", bootstrap);
    await setMeta("bootstrapAt", requestedAt);
    await localDb.meta.delete("deactivated");
    return bootstrap;
  });
}

/** Pulls catalog changes since the stored cursor. Deleted products are dropped from the device. */
async function pullCatalog(api: PosApi, device: DeviceRegistration): Promise<void> {
  let cursor = (await getMeta("catalogCursor")) ?? 0;
  for (;;) {
    const page = await parseResponse(
      api.api.v1.pos.catalog.$get({ query: { cursor: String(cursor), limit: String(CATALOG_PAGE_SIZE) } }),
    );
    const saved = await localDb.transaction("rw", [localDb.products, localDb.meta], async () => {
      if (!(await isCurrent(device))) return false;
      if (((await getMeta("catalogCursor")) ?? 0) !== cursor) return false;
      const kept = page.products.filter((p) => !p.deleted).map((p) => ({ ...p, searchText: buildSearchText(p) }));
      const removed = page.products.filter((p) => p.deleted).map((p) => p.id);
      if (kept.length > 0) await localDb.products.bulkPut(kept);
      if (removed.length > 0) await localDb.products.bulkDelete(removed);
      await setMeta("catalogCursor", page.cursor);
      return true;
    });
    if (!saved || !page.hasMore || page.cursor <= cursor) return;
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
async function syncLogo(api: PosApi, device: DeviceRegistration, settings: TicketSettings): Promise<void> {
  if (!settings.hasLogo || !settings.logoVersion) {
    await saveMeta(device, () => localDb.meta.delete("logo"));
    return;
  }
  const cached = await getMeta("logo");
  if (cached?.version === settings.logoVersion) return;
  const response = await api.api.v1.files.logo.$get();
  // Keep the previous logo when the download fails.
  if (!response.ok) return;
  const dataUrl = await blobToDataUrl(await response.blob());
  const logo = { version: settings.logoVersion, dataUrl };
  await saveMeta(device, () => setMeta("logo", logo));
}

function errorStatus(error: unknown): number | undefined {
  return error instanceof PushHttpError ? error.status : apiErrorStatus(error);
}

/** A 403 answered by the API itself, not by a proxy in front of it. */
function isDeactivatedError(error: unknown): boolean {
  if (apiErrorStatus(error) !== 403) return false;
  const data = (error as { detail?: { data?: { error?: unknown } } }).detail?.data;
  return typeof data?.error === "string";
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
  const api = createPosApi(device.token);
  setState({ running: true });
  let firstError: unknown = null;
  try {
    // A failed push (e.g. server error) must not stop the other push or the device from
    // receiving catalog updates.
    const options = { registerId: device.registerId };
    for (const push of [
      () => processOutbox(saleNoteOutbox, pushSaleNotes(api), options),
      () => processOutbox(cashMovementOutbox, pushCashMovements(api), options),
    ]) {
      try {
        await push();
      } catch (error) {
        if (errorStatus(error) === 401) throw error;
        firstError ??= error;
      }
    }
    try {
      await uploadPendingVouchers(device.registerId, uploadVoucher(api));
    } catch (error) {
      if (errorStatus(error) === 401) throw error;
      firstError ??= error;
    }
    // The pushes above still work for a deactivated register; the bootstrap answers 403.
    const bootstrap = await pullBootstrap(api, device).catch(async (error) => {
      if (!isDeactivatedError(error)) throw error;
      await saveMeta(device, () => setMeta("deactivated", true));
      return null;
    });
    if (bootstrap) {
      await pullCatalog(api, device);
      await syncLogo(api, device, bootstrap.settings).catch((error) => console.warn("Logo download failed", error));
      await saveMeta(device, () => setMeta("lastSyncAt", new Date().toISOString()));
    }
  } catch (error) {
    firstError ??= error;
  }
  if (!(await isCurrent(device))) {
    // How the previous registration ended is not the state of the new one, which syncs next.
    rerun = true;
    firstError = null;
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
