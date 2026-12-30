import { type ClientResponse, parseResponse } from "hono/client";
import { z } from "zod";
import { apiErrorStatus } from "./api";

const branchesResponseSchema = z.object({
  branches: z.array(z.object({ id: z.string(), name: z.string() })),
});

export type Branch = z.infer<typeof branchesResponseSchema>["branches"][number];

/**
 * Branches the user works in. The endpoint arrives with task B1: until then it answers 404, which
 * means there are none. Replace this with `api.branches.$get()` once it exists.
 */
export async function fetchBranches(): Promise<Branch[]> {
  try {
    const response = (await fetch("/api/v1/branches")) as unknown as ClientResponse<unknown>;
    return branchesResponseSchema.parse(await parseResponse(response)).branches;
  } catch (error) {
    if (apiErrorStatus(error) === 404) return [];
    throw error;
  }
}

/** The branch to start in: the one chosen before on this computer, if it is still there. */
export function pickBranch(branches: readonly Branch[], savedId: string | null): Branch | null {
  return branches.find((branch) => branch.id === savedId) ?? branches[0] ?? null;
}
