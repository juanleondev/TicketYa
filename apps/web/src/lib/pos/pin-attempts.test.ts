import { describe, expect, it } from "vitest";
import {
  type AttemptsStorage,
  clearPinAttempts,
  getPinAttempts,
  MAX_PIN_ATTEMPTS,
  PIN_LOCKOUT_MS,
  recordPinFailure,
} from "./pin-attempts";

function storage(): AttemptsStorage {
  const items = new Map<string, string>();
  return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => void items.set(key, value) };
}

describe("PIN attempts", () => {
  it("locks a seller after five wrong PINs, whatever component asks", () => {
    const store = storage();
    for (let i = 1; i < MAX_PIN_ATTEMPTS; i++) {
      expect(recordPinFailure("ana", 1000, store)).toEqual({ failures: i, lockedUntil: null });
    }
    // A remounted keypad (another seller picked and back, or a reload) reads the same counter.
    expect(getPinAttempts("ana", store).failures).toBe(MAX_PIN_ATTEMPTS - 1);
    expect(recordPinFailure("ana", 1000, store)).toEqual({ failures: 0, lockedUntil: 1000 + PIN_LOCKOUT_MS });
    expect(getPinAttempts("ana", store).lockedUntil).toBe(1000 + PIN_LOCKOUT_MS);
    expect(getPinAttempts("luis", store)).toEqual({ failures: 0, lockedUntil: null });
  });

  it("forgets the attempts after a correct PIN", () => {
    const store = storage();
    recordPinFailure("ana", 1000, store);
    clearPinAttempts("ana", store);
    expect(getPinAttempts("ana", store)).toEqual({ failures: 0, lockedUntil: null });
  });

  it("ignores corrupt stored data", () => {
    const store = storage();
    store.setItem("ticketya.pinAttempts", "not json");
    expect(getPinAttempts("ana", store)).toEqual({ failures: 0, lockedUntil: null });
  });
});
