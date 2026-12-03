import type { PosSaleNotesResponse, SaleNoteInput } from "@ticketya/shared";
import { describe, expect, it, vi } from "vitest";
import { type OutboxStore, type PendingNote, PUSH_BATCH_SIZE, PushHttpError, processOutbox } from "./outbox";

type Status = "pending" | "synced" | "rejected";

/** In-memory outbox with the same semantics as the Dexie store. */
function memoryStore(noteIds: string[], options: { orphanSeqs?: number[]; registerOf?: (id: string) => string } = {}) {
  const notes = new Map<string, { note: SaleNoteInput; status: Status; reason?: string; syncedAt?: string }>();
  const outbox = new Map<number, { noteId: string; attempts: number }>();
  noteIds.forEach((id, i) => {
    const seq = i + 1;
    const registerId = options.registerOf?.(id) ?? "register-a";
    if (!options.orphanSeqs?.includes(seq)) {
      notes.set(id, { note: { id, registerId } as SaleNoteInput, status: "pending" });
    }
    outbox.set(seq, { noteId: id, attempts: 0 });
  });
  const store: OutboxStore = {
    async nextBatch(afterSeq, limit) {
      return [...outbox.entries()]
        .filter(([seq]) => seq > afterSeq)
        .sort(([a], [b]) => a - b)
        .slice(0, limit)
        .map(([seq, entry]): PendingNote => ({ seq, note: notes.get(entry.noteId)?.note }));
    },
    async markSynced(seqs, ids, syncedAt) {
      for (const id of ids) Object.assign(notes.get(id) ?? {}, { status: "synced", syncedAt });
      for (const seq of seqs) outbox.delete(seq);
    },
    async markRejected(seq, id, reason) {
      Object.assign(notes.get(id) ?? {}, { status: "rejected", reason });
      outbox.delete(seq);
    },
    async markFailed(seqs) {
      for (const seq of seqs) {
        const entry = outbox.get(seq);
        if (entry) entry.attempts++;
      }
    },
    async drop(seqs) {
      for (const seq of seqs) outbox.delete(seq);
    },
  };
  return { store, notes, outbox };
}

const ids = (count: number) => Array.from({ length: count }, (_, i) => `note-${i + 1}`);
const acceptAll = async (batch: SaleNoteInput[]): Promise<PosSaleNotesResponse> => ({
  accepted: batch.map((note) => note.id),
  rejected: [],
});

describe("processOutbox", () => {
  it("pushes in batches of at most 50 and marks notes synced", async () => {
    const { store, notes, outbox } = memoryStore(ids(120));
    const push = vi.fn(acceptAll);
    const result = await processOutbox(store, push, { now: () => new Date("2026-12-02T15:00:00Z") });

    expect(push.mock.calls.map(([batch]) => batch.length)).toEqual([PUSH_BATCH_SIZE, PUSH_BATCH_SIZE, 20]);
    expect(result).toEqual({ synced: 120, rejected: 0, failed: 0 });
    expect(outbox.size).toBe(0);
    expect(notes.get("note-7")).toMatchObject({ status: "synced", syncedAt: "2026-12-02T15:00:00.000Z" });
  });

  it("stores rejection reasons", async () => {
    const { store, notes, outbox } = memoryStore(ids(3));
    const result = await processOutbox(store, async () => ({
      accepted: ["note-1", "note-3"],
      rejected: [{ id: "note-2", reason: "La serie y el número ya fueron usados por otra nota." }],
    }));
    expect(result).toEqual({ synced: 2, rejected: 1, failed: 0 });
    expect(notes.get("note-2")).toMatchObject({ status: "rejected", reason: expect.stringMatching(/ya fueron/) });
    expect(outbox.size).toBe(0);
  });

  it("keeps notes pending and rethrows on network errors", async () => {
    const { store, notes, outbox } = memoryStore(ids(60));
    const push = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(processOutbox(store, push)).rejects.toThrow("Failed to fetch");
    expect(push).toHaveBeenCalledTimes(1);
    expect(outbox.size).toBe(60);
    expect(outbox.get(1)?.attempts).toBe(1);
    expect(outbox.get(51)?.attempts).toBe(0);
    expect(notes.get("note-1")?.status).toBe("pending");
  });

  it("keeps notes pending on server errors", async () => {
    const { store, outbox } = memoryStore(ids(2));
    await expect(processOutbox(store, async () => Promise.reject(new PushHttpError(503, "Down")))).rejects.toThrow(
      "Down",
    );
    expect(outbox.size).toBe(2);
  });

  it("isolates a note that fails validation by retrying one by one", async () => {
    const { store, notes, outbox } = memoryStore(ids(3));
    const push = vi.fn(async (batch: SaleNoteInput[]) => {
      if (batch.some((note) => note.id === "note-2")) throw new PushHttpError(400, 'Dato inválido en "saleNotes.0".');
      return acceptAll(batch);
    });
    const result = await processOutbox(store, push);
    expect(push).toHaveBeenCalledTimes(4);
    expect(result).toEqual({ synced: 2, rejected: 1, failed: 0 });
    expect(notes.get("note-2")).toMatchObject({ status: "rejected", reason: 'Dato inválido en "saleNotes.0".' });
    expect(outbox.size).toBe(0);
  });

  it("drops outbox entries whose note is gone", async () => {
    const { store, outbox } = memoryStore(ids(3), { orphanSeqs: [2] });
    const push = vi.fn(acceptAll);
    const result = await processOutbox(store, push);
    expect(push.mock.calls[0]?.[0].map((note) => note.id)).toEqual(["note-1", "note-3"]);
    expect(result.synced).toBe(2);
    expect(outbox.size).toBe(0);
  });

  it("does not retry unanswered notes in the same run", async () => {
    const { store, outbox } = memoryStore(ids(2));
    const push = vi.fn(async () => ({ accepted: ["note-1"], rejected: [] }));
    const result = await processOutbox(store, push);
    expect(push).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ synced: 1, rejected: 0, failed: 1 });
    expect(outbox.get(2)?.attempts).toBe(1);
  });

  it("keeps the notes of another register pending instead of pushing them with this token", async () => {
    // The browser issued note-1 and note-3 as register A, then was activated for register B.
    const { store, notes, outbox } = memoryStore(ids(3), {
      registerOf: (id) => (id === "note-2" ? "register-b" : "register-a"),
    });
    const push = vi.fn(acceptAll);
    const result = await processOutbox(store, push, { registerId: "register-b" });
    expect(push.mock.calls.map(([batch]) => batch.map((note) => note.id))).toEqual([["note-2"]]);
    expect(result).toEqual({ synced: 1, rejected: 0, failed: 0 });
    expect(notes.get("note-1")?.status).toBe("pending");
    expect(notes.get("note-3")?.status).toBe("pending");
    expect([...outbox.values()].map((entry) => [entry.noteId, entry.attempts])).toEqual([
      ["note-1", 0],
      ["note-3", 0],
    ]);

    // Activated for register A again: its notes go out.
    await processOutbox(store, push, { registerId: "register-a" });
    expect(notes.get("note-1")?.status).toBe("synced");
    expect(outbox.size).toBe(0);
  });

  it("does nothing with an empty outbox", async () => {
    const { store } = memoryStore([]);
    const push = vi.fn(acceptAll);
    expect(await processOutbox(store, push)).toEqual({ synced: 0, rejected: 0, failed: 0 });
    expect(push).not.toHaveBeenCalled();
  });
});
