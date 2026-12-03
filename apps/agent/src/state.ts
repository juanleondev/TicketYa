import { readFile, writeFile } from "node:fs/promises";

export interface AgentState {
  /** Highest `sourceUpdatedAt` already pushed, as ISO string. */
  lastIncrementalSince: string | null;
  /** Local date (YYYY-MM-DD) of the last full snapshot. */
  lastFullSyncDate: string | null;
}

const EMPTY_STATE: AgentState = { lastIncrementalSince: null, lastFullSyncDate: null };

export async function readState(path: string): Promise<AgentState> {
  try {
    return { ...EMPTY_STATE, ...JSON.parse(await readFile(path, "utf8")) };
  } catch {
    return { ...EMPTY_STATE };
  }
}

export async function writeState(path: string, state: AgentState): Promise<void> {
  await writeFile(path, JSON.stringify(state, null, 2));
}
