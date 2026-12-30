"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useState, useSyncExternalStore } from "react";
import { getMeta, localDb } from "../local-db";
import { ProductSearchIndex } from "./search";
import { getSyncState, resetSyncState, runSync, subscribeSyncState } from "./sync-engine";
import { getUnsent, type Unsent } from "./unsent";

const SYNC_INTERVAL_MS = 60_000;

/** Live Dexie reads for the POS. `undefined` means still loading, `null` means absent. */

export function useBootstrap() {
  return useLiveQuery(async () => (await getMeta("bootstrap")) ?? null);
}

export function useSellers() {
  return useLiveQuery(() => localDb.sellers.toArray().then((sellers) => sellers.sort(byName)));
}

export function usePaymentMethods() {
  return useLiveQuery(() => localDb.paymentMethods.orderBy("sortOrder").toArray());
}

export function useLogoDataUrl(): string | null {
  return useLiveQuery(async () => (await getMeta("logo"))?.dataUrl ?? null) ?? null;
}

/** Notes the server refused; they never reach the admin panel, so the header keeps showing them. */
export function useRejectedCount(): number {
  return useLiveQuery(() => localDb.saleNotes.where("syncStatus").equals("rejected").count()) ?? 0;
}

/** Notes of the current register that wait for an administrator, because their number is repeated. */
export function useHeldCount(): number {
  const count = useLiveQuery(async () => {
    const registerId = (await getMeta("device"))?.registerId;
    const held = localDb.saleNotes.where("syncStatus").equals("held");
    return held.filter((note) => note.registerId === registerId).count();
  });
  return count ?? 0;
}

/** Cash movements the server refused; shown in the header like rejected notes. */
export function useRejectedCashCount(): number {
  return useLiveQuery(() => localDb.cashMovements.where("syncStatus").equals("rejected").count()) ?? 0;
}

/** Every movement recorded on this device, newest first (they are few: loans need the whole history). */
export function useCashMovements() {
  return useLiveQuery(() => localDb.cashMovements.orderBy("occurredAt").reverse().toArray());
}

/** The register was deactivated by an admin; undefined while loading. */
export function useDeactivated(): boolean | undefined {
  return useLiveQuery(async () => (await getMeta("deactivated")) === true);
}

/** What the current register still has to send. */
export function useUnsent(): Unsent | undefined {
  return useLiveQuery(async () => {
    const registerId = (await getMeta("device"))?.registerId;
    return getUnsent((record) => record.registerId === registerId);
  });
}

/** What another register left in this browser. It waits until that register is activated here again. */
export function useOtherRegisterUnsent(): Unsent | undefined {
  return useLiveQuery(async () => {
    const registerId = (await getMeta("device"))?.registerId;
    return getUnsent((record) => record.registerId !== registerId);
  });
}

/** Notes and movements of the current register that the server refused. */
export function useOwnRejectedCount(): number | undefined {
  return useLiveQuery(async () => {
    const registerId = (await getMeta("device"))?.registerId;
    const ofRegister = (record: { registerId: string }) => record.registerId === registerId;
    const [notes, movements] = await Promise.all([
      localDb.saleNotes.where("syncStatus").equals("rejected").filter(ofRegister).count(),
      localDb.cashMovements.where("syncStatus").equals("rejected").filter(ofRegister).count(),
    ]);
    return notes + movements;
  });
}

/** When the stored bootstrap was requested. */
export function useBootstrapAt() {
  return useLiveQuery(async () => (await getMeta("bootstrapAt")) ?? null);
}

export function useLastSyncAt(): string | null {
  return useLiveQuery(async () => (await getMeta("lastSyncAt")) ?? null) ?? null;
}

/** Building the index blocks a tablet for a second or two, and a first download has dozens of pages. */
const INDEX_PAUSE_MS = 5_000;

/**
 * Search index over the local catalog, rebuilt when the catalog changes: at once, except while a sync
 * brings page after page. Then it waits a little between builds, and the end of the sync brings the rest.
 */
export function useCatalogIndex(): ProductSearchIndex | undefined {
  // Saved with the products of each page, also by another window.
  const cursor = useLiveQuery(async () => (await getMeta("catalogCursor")) ?? null);
  const { running } = useSyncState();
  const [built, setBuilt] = useState<{ index: ProductSearchIndex; cursor: number | null; at: number }>();
  const [error, setError] = useState<unknown>();

  useEffect(() => {
    if (cursor === undefined || built?.cursor === cursor) return;
    let cancelled = false;
    const build = async () => {
      const [products, read] = await localDb.transaction("r", [localDb.products, localDb.meta], () =>
        Promise.all([localDb.products.toArray(), getMeta("catalogCursor")]),
      );
      if (cancelled) return;
      const index = new ProductSearchIndex(products);
      setBuilt({ index, cursor: read ?? null, at: Date.now() });
    };
    const wait = running && built?.index.size ? Math.max(0, built.at + INDEX_PAUSE_MS - Date.now()) : 0;
    const timer = window.setTimeout(() => void build().catch((cause) => !cancelled && setError(cause)), wait);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cursor, running, built]);

  // The error page can try again, an endless "loading" cannot. With an index, the sale in progress matters more.
  if (error && !built) throw error;
  return built?.index;
}

export function useSyncState() {
  return useSyncExternalStore(subscribeSyncState, getSyncState, getSyncState);
}

/**
 * Syncs on mount, every minute, when the connection comes back and when the
 * tab becomes visible. Mounted once per device activation (see `PosShell`).
 */
export function useSyncScheduler() {
  useEffect(() => {
    resetSyncState();
    const sync = () => void runSync();
    const onVisible = () => {
      if (document.visibilityState === "visible") sync();
    };
    sync();
    const interval = window.setInterval(sync, SYNC_INTERVAL_MS);
    window.addEventListener("online", sync);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("online", sync);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
}

function subscribeOnline(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

/** `navigator.onLine`; assumed online during server rendering. */
export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

function byName(a: { name: string }, b: { name: string }) {
  return a.name.localeCompare(b.name, "es");
}
