import type { SyncPushResponse } from "@ticketya/shared";

/**
 * Max records per push (`posSaleNotesRequestSchema`, `posCashMovementsRequestSchema`).
 */
export const PUSH_BATCH_SIZE = 50;

/** HTTP failure of a push; network failures are thrown as other errors. */
export class PushHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "PushHttpError";
  }
}

/** What the outbox pushes: sale notes and cash movements, both created on the device. */
export interface OutboxRecord {
  id: string;
  registerId: string;
}

export interface PendingEntry<T extends OutboxRecord> {
  /** Outbox sequence. */
  seq: number;
  /** Undefined when the outbox points to a record that no longer exists. */
  record: T | undefined;
}

/** Storage side of one type of outbox entry (Dexie in the app, in memory in tests). */
export interface OutboxStore<T extends OutboxRecord> {
  /** Oldest outbox entries of this store's type with `seq > afterSeq` first. */
  nextBatch(afterSeq: number, limit: number): Promise<PendingEntry<T>[]>;
  markSynced(seqs: number[], ids: string[], syncedAt: string): Promise<void>;
  markRejected(seq: number, id: string, reason: string): Promise<void>;
  /** The server keeps it apart, and a person decides: its entry stays, to ask again on the next run. */
  markHeld(id: string, discarded: boolean): Promise<void>;
  /** Keeps the entries for a later attempt. */
  markFailed(seqs: number[]): Promise<void>;
  /** Removes entries whose record is gone. */
  drop(seqs: number[]): Promise<void>;
}

/** Sends one batch; the server answers which ids it stored (or already had), refused or keeps apart. */
export type PushRecords<T extends OutboxRecord> = (records: T[]) => Promise<SyncPushResponse>;

export interface OutboxResult {
  synced: number;
  rejected: number;
  /** Records still pending after this run. */
  failed: number;
}

export interface ProcessOutboxOptions {
  /**
   * Register the device token belongs to. Records created while the browser
   * was activated for another register stay pending: the server would reject
   * them for this token, and they are pushed again once that register is
   * reactivated.
   */
  registerId?: string;
  now?: () => Date;
}

/**
 * Pushes one type of outbox entry in batches until there is none left.
 * Entries go out in `seq` order, so a loan always reaches the server before
 * its repayment. Accepted records become `synced`, rejected ones `rejected`
 * with the server's reason, and those it keeps apart `held` or `discarded`. Network and server errors stop the run and keep
 * the records pending (re-thrown so the caller can show them). A 400 means
 * the batch did not validate as a whole; the batch is retried one record at
 * a time so one bad record cannot block the rest, and a single record that
 * still fails validation is rejected with the message.
 */
export async function processOutbox<T extends OutboxRecord>(
  store: OutboxStore<T>,
  push: PushRecords<T>,
  { registerId, now = () => new Date() }: ProcessOutboxOptions = {},
): Promise<OutboxResult> {
  const result: OutboxResult = { synced: 0, rejected: 0, failed: 0 };

  async function pushBatch(batch: PendingEntry<T>[]): Promise<void> {
    const records = batch.flatMap((pending) => (pending.record ? [pending.record] : []));
    let response: SyncPushResponse;
    try {
      response = await push(records);
    } catch (error) {
      if (error instanceof PushHttpError && error.status === 400) {
        if (batch.length > 1) {
          for (const pending of batch) await pushBatch([pending]);
          return;
        }
        const [pending] = batch;
        if (pending?.record) {
          await store.markRejected(pending.seq, pending.record.id, error.message);
          result.rejected++;
          return;
        }
      }
      await store.markFailed(batch.map((pending) => pending.seq));
      result.failed += batch.length;
      throw error;
    }

    const accepted = new Set(response.accepted);
    const rejected = new Map(response.rejected.map((item) => [item.id, item.reason]));
    const held = new Map(response.held?.map((item) => [item.id, item.discarded]));
    const synced: PendingEntry<T>[] = [];
    const unanswered: number[] = [];
    for (const pending of batch) {
      const id = pending.record?.id;
      if (!id) continue;
      const reason = rejected.get(id);
      const discarded = held.get(id);
      if (accepted.has(id)) synced.push(pending);
      else if (reason !== undefined) {
        await store.markRejected(pending.seq, id, reason);
        result.rejected++;
      } else if (discarded !== undefined) await store.markHeld(id, discarded);
      else unanswered.push(pending.seq);
    }
    if (synced.length > 0) {
      await store.markSynced(
        synced.map((pending) => pending.seq),
        synced.flatMap((pending) => (pending.record ? [pending.record.id] : [])),
        now().toISOString(),
      );
      result.synced += synced.length;
    }
    if (unanswered.length > 0) {
      // Should not happen; keep them for the next run instead of looping now.
      await store.markFailed(unanswered);
      result.failed += unanswered.length;
    }
  }

  // Walk the outbox once in `seq` order, so entries kept for later are not retried in this run.
  let afterSeq = 0;
  for (;;) {
    const batch = await store.nextBatch(afterSeq, PUSH_BATCH_SIZE);
    if (batch.length === 0) return result;
    afterSeq = Math.max(...batch.map((pending) => pending.seq));

    const orphans = batch.filter((pending) => !pending.record).map((pending) => pending.seq);
    if (orphans.length > 0) await store.drop(orphans);
    const pushable = batch.filter(
      (pending) => pending.record && (registerId === undefined || pending.record.registerId === registerId),
    );
    if (pushable.length > 0) await pushBatch(pushable);
  }
}
