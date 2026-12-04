import { type CompanionClaimResponse, companionClaimResponseSchema } from "@ticketya/shared";

/** The phone's link to a register, kept in this browser only. */
export type CompanionLink = CompanionClaimResponse;

const STORAGE_KEY = "ticketya.companion";

/** Pairing code from a `/c#<code>` link opened by scanning the register's QR. */
export function pairCodeFromHash(hash: string): string | null {
  const code = hash.replace(/^#/, "").trim();
  return code === "" ? null : code;
}

/** Stored link, or null when there is none, it is unreadable or it already expired. */
export function loadCompanionLink(now = new Date()): CompanionLink | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const link = companionClaimResponseSchema.safeParse(JSON.parse(raw));
    if (!link.success || new Date(link.data.expiresAt) <= now) return null;
    return link.data;
  } catch {
    return null;
  }
}

export function saveCompanionLink(link: CompanionLink): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(link));
  } catch {
    // Private mode or blocked storage: the link lasts until the page is closed.
  }
}

export function clearCompanionLink(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored.
  }
}
