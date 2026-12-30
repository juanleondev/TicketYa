import type { Session } from "@ticketya/erp-api/session";
import { type ClientResponse, parseResponse } from "hono/client";
import { z } from "zod";
import { apiErrorStatus, sessionHeaders } from "./api";

const branchSchema = z.object({ id: z.string(), name: z.string() });
const branchesResponseSchema = z.object({ branches: z.array(branchSchema) });

export type Branch = z.infer<typeof branchSchema>;

/**
 * Branches the user works in. The endpoint arrives with task B1: until then it answers 404, which
 * means there are none. Replace this with `api.branches.$get()` once it exists.
 */
export async function fetchBranches(session: Session): Promise<Branch[]> {
  try {
    const response = (await fetch("/api/v1/branches", {
      headers: sessionHeaders(session),
    })) as unknown as ClientResponse<unknown>;
    return branchesResponseSchema.parse(await parseResponse(response)).branches;
  } catch (error) {
    if (apiErrorStatus(error) === 404) return [];
    throw error;
  }
}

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

export function saveBranch(session: Session, branch: Branch): void {
  try {
    const key = storageKey(session);
    const value = JSON.stringify(branch);
    sessionStorage.setItem(key, value);
    localStorage.setItem(key, value);
  } catch {
    // Not remembered; the choice still works until the page is closed.
  }
}
