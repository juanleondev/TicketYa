import type { Bindings } from "../types";

/** "Look at this document, this void or this guide". The database says what to do with it, so a repeated or late message does no harm. */
export type SendJob = { tenantId: string } & ({ documentId: string } | { voidId: string } | { guideId: string });

const MAX_BATCH = 100;
const MAX_DELAY_SECONDS = 86_400;

/** `at`: when it should arrive. */
export async function enqueueSends(env: Pick<Bindings, "ERP_SENDS">, jobs: SendJob[], at?: Date): Promise<void> {
  const seconds = at ? Math.ceil((at.getTime() - Date.now()) / 1000) : 0;
  const delaySeconds = Math.min(Math.max(seconds, 0), MAX_DELAY_SECONDS);
  for (let start = 0; start < jobs.length; start += MAX_BATCH) {
    await env.ERP_SENDS.sendBatch(jobs.slice(start, start + MAX_BATCH).map((body) => ({ body, delaySeconds })));
  }
}

/** For requests, once `write` returns. What they saved stands even if the queue fails: the scheduled run finds it. */
export async function trySendSoon(env: Pick<Bindings, "ERP_SENDS">, jobs: SendJob[]): Promise<void> {
  try {
    await enqueueSends(env, jobs);
  } catch (error) {
    console.error(`${jobs.length} documents were left for the scheduled run: ${error}`);
  }
}
