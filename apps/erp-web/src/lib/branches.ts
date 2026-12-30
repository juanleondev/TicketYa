import type { Session } from "@ticketya/erp-api/session";
import { z } from "zod";

const branchSchema = z.object({ id: z.string(), name: z.string() });

export type Branch = z.infer<typeof branchSchema>;

/**
 * Where the user works: their branch, or the first one if they never had any. When theirs is not in
 * the list any more, none: they must choose, because their documents would go to another branch.
 */
export function currentBranch(branches: readonly Branch[], chosen: Branch | null) {
  if (!chosen) return { branch: branches[0] ?? null, closedBranch: null };
  const branch = branches.find(({ id }) => id === chosen.id) ?? null;
  return { branch, closedBranch: branch ? null : chosen };
}

const storageKey = ({ tenantId, user }: Session) => `erp.branch.${tenantId}.${user.id}`;

/** The branch of this tab or, in a new tab, the last one used on this computer. */
export function readSavedBranch(session: Session): Branch | null {
  try {
    const key = storageKey(session);
    return branchSchema.parse(JSON.parse(sessionStorage.getItem(key) ?? localStorage.getItem(key) ?? ""));
  } catch {
    // Nothing saved, or a browser that blocks site data.
    return null;
  }
}

export function saveBranch(session: Session, { id, name }: Branch): void {
  try {
    const key = storageKey(session);
    const value = JSON.stringify({ id, name });
    sessionStorage.setItem(key, value);
    localStorage.setItem(key, value);
  } catch {
    // Not remembered; the choice still works until the page is closed.
  }
}
