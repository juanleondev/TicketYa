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

const isMoving = (entry: NoteDocument) =>
  entry.document ? entry.document.state === "pending" || voidOf(entry) === "pending" : !entry.voided;

/** Whether its paper may still be given. The ERP has the last word. */
export const canPrint = (entry: NoteDocument | undefined) =>
  !entry || (!entry.voided && (!entry.document || ["pending", "accepted"].includes(entry.document.state)));

/**
 * How the documents of these sales are going, by sale note. Without connection, or for a sale that was not sent or is of
 * another register, there is nothing to say.
 */
export function useNoteDocuments(notes: LocalSaleNote[], registerId: string | undefined) {
  const ids = notes
    .filter((note) => note.requestedDocument && note.syncStatus === "synced" && note.registerId === registerId)
    .map(({ id }) => id);
  const { data } = useQuery({
    queryKey: ["pos", "documents", registerId, ids],
    queryFn: async ({ signal }) => {
      const found = new Map<string, NoteDocument>();
      for (let start = 0; start < ids.length; start += BATCH) {
        const json = { saleNoteIds: ids.slice(start, start + BATCH) };
        const { documents } = await parseResponse(posApi().api.v1.pos.documents.$post({ json }, { init: { signal } }));
        for (const entry of documents) found.set(entry.saleNoteId, entry);
      }
      return found;
    },
    enabled: ids.length > 0,
    // They come back to the history to see what changed.
    staleTime: 0,
    // One more sale, or another filter: the others keep what they show.
    placeholderData: (previous) => previous,
    refetchInterval: ({ state }) =>
      state.dataUpdateCount < MAX_POLLS && [...(state.data?.values() ?? [])].some(isMoving) ? POLL_MS : false,
  });
  return data;
}
