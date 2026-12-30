"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { getMeta, type LocalSyncStatus, localDb } from "../local-db";
import { ProductSearchIndex } from "./search";
import { getSyncState, resetSyncState, runSync, subscribeSyncState } from "./sync-engine";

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

export function usePendingCount(): number {
  return useLiveQuery(() => localDb.saleNotes.where("syncStatus").equals("pending").count()) ?? 0;
}

/** Notes the server refused; they never reach the admin panel, so the header keeps showing them. */
export function useRejectedCount(): number {
  return useLiveQuery(() => localDb.saleNotes.where("syncStatus").equals("rejected").count()) ?? 0;
}

/** Cash movements waiting in the outbox. */
export function usePendingCashCount(): number {
  return useLiveQuery(() => localDb.cashMovements.where("syncStatus").equals("pending").count()) ?? 0;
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

/** What the current register still has to send (notes, movements and photos), and what the server refused. */
export function useUnsentCounts(): { pending: number; rejected: number } | undefined {
  return useLiveQuery(async () => {
    const registerId = (await getMeta("device"))?.registerId;
    const ofRegister = (record: { registerId: string }) => record.registerId === registerId;
    const count = async (syncStatus: LocalSyncStatus) => {
      const notes = await localDb.saleNotes.where("syncStatus").equals(syncStatus).filter(ofRegister).count();
      const movements = await localDb.cashMovements.where("syncStatus").equals(syncStatus).filter(ofRegister).count();
      return notes + movements;
    };
    const [pending, rejected, photos] = await Promise.all([
      count("pending"),
      count("rejected"),
      localDb.vouchers.filter((voucher) => voucher.saleNoteId !== undefined).count(),
    ]);
    return { pending: pending + photos, rejected };
  });
}

/** When the stored bootstrap was requested. */
export function useBootstrapAt() {
  return useLiveQuery(async () => (await getMeta("bootstrapAt")) ?? null);
}

export function useLastSyncAt(): string | null {
  return useLiveQuery(async () => (await getMeta("lastSyncAt")) ?? null) ?? null;
}

/** Search index over the local catalog, rebuilt whenever the catalog changes. */
export function useCatalogIndex(): ProductSearchIndex | undefined {
  const products = useLiveQuery(() => localDb.products.toArray());
  return useMemo(() => (products ? new ProductSearchIndex(products) : undefined), [products]);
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
