import { useQuery } from "@tanstack/react-query";
import type { PosDocumentsResponse, SaleDocument } from "@ticketya/shared";
import { parseResponse, posApi } from "../api";
import type { LocalSaleNote } from "../local-db";

export type NoteDocument = PosDocumentsResponse["documents"][number];

/** The most sales that the server answers in one request. */
const BATCH = 100;
/** While the ERP or SUNAT is still working on something that is on the screen. */
const POLL_MS = 15_000;
/** What waits for a person can take days: after this many answers, only on focus or when they come back. */
const MAX_POLLS = 40;

/** The void of the document of a sale that is void: also when the ERP does not know of it yet. */
export const voidOf = ({ voided, document }: NoteDocument): SaleDocument["void"] =>
  document?.void ?? (voided && document ? "pending" : null);

/** Rejected and to review too: someone may fix it while the customer waits. */
const isMoving = (entry: NoteDocument) => {
  const { document, voided } = entry;
  if (!document) return !voided;
  return (
    ["pending", "in_review", "rejected"].includes(document.state) ||
    voidOf(entry) === "pending" ||
    document.creditNotes.some(({ state }) => state === "pending")
  );
};

/** Whether its paper may still be given. The ERP has the last word. */
export const canPrint = (entry: NoteDocument | undefined) =>
  !entry || (!entry.voided && (!entry.document || ["pending", "accepted"].includes(entry.document.state)));

/** The last that is known of each sale: it stays on screen while a request waits or fails, also with another list. */
const known = new Map<string, NoteDocument>();

/**
 * What the server knows of these sales, by sale note: whether they are void, and how their documents are going. There is
 * nothing to say of a sale that was not sent, or of another register.
 */
export function useNoteDocuments(notes: LocalSaleNote[], registerId: string | undefined) {
  const sent = notes.filter((note) => note.syncStatus === "synced" && note.registerId === registerId);
  const ids = sent.map(({ id }) => id);
  useQuery({
    queryKey: ["pos", "documents", registerId, ids],
    queryFn: async ({ signal }) => {
      for (let start = 0; start < ids.length; start += BATCH) {
        const json = { saleNoteIds: ids.slice(start, start + BATCH) };
        const { documents } = await parseResponse(posApi().api.v1.pos.documents.$post({ json }, { init: { signal } }));
        for (const entry of documents) known.set(entry.saleNoteId, entry);
      }
      // Only to draw again.
      return Date.now();
    },
    enabled: ids.length > 0,
    // They come back to the history to see what changed.
    staleTime: 0,
    refetchInterval: ({ state }) => {
      if (state.dataUpdateCount + state.errorUpdateCount >= MAX_POLLS) return false;
      const moving = sent.some(({ id, requestedDocument }) => {
        const entry = known.get(id);
        return requestedDocument && entry && isMoving(entry);
      });
      return moving || state.status === "error" ? POLL_MS : false;
    },
  });
  return new Map(ids.flatMap((id) => (known.has(id) ? [[id, known.get(id) as NoteDocument]] : [])));
}
