/**
 * Failed PIN attempts per seller, kept outside the keypad component so the
 * lockout survives picking another seller, remounting or reloading the page.
 * Stored in `localStorage` of this device; without storage (private mode) it
 * falls back to memory for the current page.
 */

export const MAX_PIN_ATTEMPTS = 5;
export const PIN_LOCKOUT_MS = 30_000;

const STORAGE_KEY = "ticketya.pinAttempts";

export interface PinAttempts {
  failures: number;
  /** Epoch ms until which the seller cannot try again. */
  lockedUntil: number | null;
}

type AttemptsBySeller = Record<string, PinAttempts>;

export interface AttemptsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const memory = new Map<string, string>();
const memoryStorage: AttemptsStorage = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => void memory.set(key, value),
};

function defaultStorage(): AttemptsStorage {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  } catch {
    // Access to localStorage can throw when site data is blocked.
  }
  return memoryStorage;
}

function readAll(storage: AttemptsStorage): AttemptsBySeller {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(STORAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as AttemptsBySeller) : {};
  } catch {
    return {};
  }
}

function writeAll(storage: AttemptsStorage, value: AttemptsBySeller): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    memoryStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  }
}

export function getPinAttempts(sellerId: string, storage = defaultStorage()): PinAttempts {
  const entry = readAll(storage)[sellerId];
  return {
    failures: typeof entry?.failures === "number" ? entry.failures : 0,
    lockedUntil: typeof entry?.lockedUntil === "number" ? entry.lockedUntil : null,
  };
}

/** Records a wrong PIN; the fifth in a row locks the seller for 30 seconds. */
export function recordPinFailure(sellerId: string, now = Date.now(), storage = defaultStorage()): PinAttempts {
  const all = readAll(storage);
  const failures = getPinAttempts(sellerId, storage).failures + 1;
  const next: PinAttempts =
    failures >= MAX_PIN_ATTEMPTS ? { failures: 0, lockedUntil: now + PIN_LOCKOUT_MS } : { failures, lockedUntil: null };
  all[sellerId] = next;
  writeAll(storage, all);
  return next;
}

export function clearPinAttempts(sellerId: string, storage = defaultStorage()): void {
  const all = readAll(storage);
  if (!(sellerId in all)) return;
  delete all[sellerId];
  writeAll(storage, all);
}
