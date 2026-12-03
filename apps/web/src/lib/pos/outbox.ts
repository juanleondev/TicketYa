import type { PosSaleNotesResponse, SaleNoteInput } from "@ticketya/shared";

/** Max notes per `POST /api/v1/pos/sale-notes` (`posSaleNotesRequestSchema`). */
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

export interface PendingNote {
  /** Outbox sequence. */
  seq: number;
  /** Undefined when the outbox points to a note that no longer exists. */
  note: SaleNoteInput | undefined;
}

/** Storage side of the outbox (Dexie in the app, in memory in tests). */
export interface OutboxStore {
  /** Oldest outbox entries with `seq > afterSeq` first. */
  nextBatch(afterSeq: number, limit: number): Promise<PendingNote[]>;
  markSynced(seqs: number[], noteIds: string[], syncedAt: string): Promise<void>;
  markRejected(seq: number, noteId: string, reason: string): Promise<void>;
  /** Keeps the entries for a later attempt. */
  markFailed(seqs: number[]): Promise<void>;
  /** Removes entries whose note is gone. */
  drop(seqs: number[]): Promise<void>;
}

export type PushNotes = (notes: SaleNoteInput[]) => Promise<PosSaleNotesResponse>;

export interface OutboxResult {
  synced: number;
  rejected: number;
  /** Notes still pending after this run. */
  failed: number;
}

export interface ProcessOutboxOptions {
  /**
   * Register the device token belongs to. Notes issued while the browser was
   * activated for another register stay pending: the server would reject them
   * for this token, and they are pushed again once that register is reactivated.
   */
  registerId?: string;
  now?: () => Date;
}

/**
 * Pushes the outbox in batches until it is empty. Accepted notes become
 * `synced`, rejected ones `rejected` with the server's reason. Network and
 * server errors stop the run and keep the notes pending (re-thrown so the
 * caller can show them). A 400 means the batch did not validate as a whole;
 * the batch is retried note by note so one bad note cannot block the rest,
 * and a single note that still fails validation is rejected with the message.
 */
export async function processOutbox(
  store: OutboxStore,
  push: PushNotes,
  { registerId, now = () => new Date() }: ProcessOutboxOptions = {},
): Promise<OutboxResult> {
  const result: OutboxResult = { synced: 0, rejected: 0, failed: 0 };

  async function pushBatch(batch: PendingNote[]): Promise<void> {
    const notes = batch.flatMap((pending) => (pending.note ? [pending.note] : []));
    let response: PosSaleNotesResponse;
    try {
      response = await push(notes);
    } catch (error) {
      if (error instanceof PushHttpError && error.status === 400) {
        if (batch.length > 1) {
          for (const pending of batch) await pushBatch([pending]);
          return;
        }
        const [pending] = batch;
        if (pending?.note) {
          await store.markRejected(pending.seq, pending.note.id, error.message);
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
    const synced: PendingNote[] = [];
    const unanswered: number[] = [];
    for (const pending of batch) {
      const id = pending.note?.id;
      if (!id) continue;
      const reason = rejected.get(id);
      if (accepted.has(id)) synced.push(pending);
      else if (reason !== undefined) {
        await store.markRejected(pending.seq, id, reason);
        result.rejected++;
      } else unanswered.push(pending.seq);
    }
    if (synced.length > 0) {
      await store.markSynced(
        synced.map((pending) => pending.seq),
        synced.flatMap((pending) => (pending.note ? [pending.note.id] : [])),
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

    const orphans = batch.filter((pending) => !pending.note).map((pending) => pending.seq);
    if (orphans.length > 0) await store.drop(orphans);
    const pushable = batch.filter(
      (pending) => pending.note && (registerId === undefined || pending.note.registerId === registerId),
    );
    if (pushable.length > 0) await pushBatch(pushable);
  }
}
