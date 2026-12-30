import { type Branches, type BranchScope, branchScope, type Session } from "@ticketya/erp-api/session";
import { type ClientResponse, parseResponse } from "hono/client";
import { z } from "zod";
import { apiErrorStatus, sessionHeaders } from "./api";
import type { Column } from "./list";

const branchSchema = z.object({ id: z.string(), name: z.string() });
const branchesResponseSchema = z.object({ branches: z.array(branchSchema) });

export type Branch = z.infer<typeof branchSchema>;

/**
 * All the branches of the company, which everyone may name. The endpoint arrives with task B1: until then it answers 404, which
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

/** What the user picks to see every branch at once. Saved like a branch; it is never sent to the API. */
export const ALL_BRANCHES: Branch = { id: "all", name: "Todas las sucursales" };

/** Of the branches of the company, those the user may see. */
export function readableBranches<T extends Branch>(branches: readonly T[], { read }: BranchScope): T[] {
  return branches.filter(({ id }) => read === "all" || read.includes(id));
}

/** Only who reads every branch, owners and accountants, sees them together; and only if there are several. */
export const canSeeAll = (branches: readonly Branch[], session: Session) =>
  branches.length > 1 && session.roles.some((role) => role === "owner" || role === "accountant");

export interface Workplace {
  branch: Branch | null;
  /** The user chose to see every branch at once. `branch` is null: nothing can be created there. */
  allBranches: boolean;
  closedBranch: Branch | null;
}

/**
 * Where the user works: their branch, or the first one where they can register if they never had any. When theirs is not in
 * the list any more, none: they must choose, because their documents would go to another branch.
 */
export function currentBranch(
  branches: readonly Branch[],
  chosen: Branch | null,
  seesAll = false,
  write: Branches = "all",
): Workplace {
  if (chosen?.id === ALL_BRANCHES.id) {
    if (seesAll) return { branch: null, allBranches: true, closedBranch: null };
    // With a single branch left there is nothing to mistake it for.
    const only = branches.length === 1 ? branches[0] : undefined;
    return { branch: only ?? null, allBranches: false, closedBranch: only ? null : chosen };
  }
  const first = branches.find(({ id }) => write === "all" || write.includes(id)) ?? branches[0];
  const branch = (chosen ? branches.find(({ id }) => id === chosen.id) : first) ?? null;
  return { branch, allBranches: false, closedBranch: branch ? null : chosen };
}

export const NO_BRANCH = "No tienes una sucursal asignada. Pídesela al dueño del negocio.";

/** Why nothing kept per branch can be created or changed now, or null when it can. */
export function readOnlyReason({ branch, allBranches }: Workplace, session: Session): string | null {
  const { read, write } = branchScope(session);
  if (read !== "all" && read.length === 0) return NO_BRANCH;
  if (write !== "all" && write.length === 0) return "Tu acceso es solo de consulta.";
  if (allBranches) return "Estás viendo todas las sucursales. Elige una para registrar algo.";
  if (!branch) return "Elige una sucursal para registrar algo.";
  return write === "all" || write.includes(branch.id) ? null : `En ${branch.name} solo puedes consultar.`;
}

/** The branch of each row, for lists and their Excel. Add it only while seeing every branch. */
export const branchColumn = <Row extends { branchName: string }>(): Column<Row> => ({
  header: "Sucursal",
  cell: ({ branchName }) => branchName,
  excel: ({ branchName }) => branchName,
  width: 24,
});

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
