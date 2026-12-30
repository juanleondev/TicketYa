import { useQuery } from "@tanstack/react-query";
import type { SaleDocument } from "@ticketya/shared";
import { useLiveQuery } from "dexie-react-hooks";
import { apiErrorStatus, parseResponse, posApi } from "../api";
import { type LocalSaleNote, localDb, type LocalNoteDocument as NoteDocument } from "../local-db";

export type { NoteDocument };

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
    document.state === "pending" ||
    (!voided && ["in_review", "rejected"].includes(document.state)) ||
    voidOf(entry) === "pending" ||
    document.creditNotes.some(({ state }) => state === "pending")
  );
};

/** Whether its paper may still be given. The ERP has the last word. */
export const canPrint = (entry: NoteDocument | undefined) =>
  !entry || (!entry.voided && (!entry.document || ["pending", "accepted"].includes(entry.document.state)));

/**
 * What the server knows of these sales, by sale note: whether they are void, and how their documents are going. The last
 * answer is kept in the device, so a void sale does not look like a good one without connection. It only asks for the
 * sales of this register that were sent.
 */
export function useNoteDocuments(notes: LocalSaleNote[], registerId: string | undefined) {
  const sent = notes.filter((note) => note.syncStatus === "synced");
  const asked = sent.filter((note) => note.registerId === registerId);
  const ids = asked.map(({ id }) => id);
  useQuery({
    queryKey: ["pos", "documents", registerId, ids],
    // Whether something can still change.
    queryFn: async ({ signal }) => {
      const entries: NoteDocument[] = [];
      for (let start = 0; start < ids.length; start += BATCH) {
        const json = { saleNoteIds: ids.slice(start, start + BATCH) };
        const { documents } = await parseResponse(posApi().api.v1.pos.documents.$post({ json }, { init: { signal } }));
        entries.push(...documents);
      }
      await localDb.noteDocuments.bulkPut(entries);
      const requested = new Set(asked.filter((note) => note.requestedDocument).map(({ id }) => id));
      return entries.some((entry) => requested.has(entry.saleNoteId) && isMoving(entry));
    },
    enabled: ids.length > 0,
    // They come back to the history to see what changed.
    staleTime: 0,
    retry: (failures, error) => failures < 3 && !isUnauthorized(error),
    refetchInterval: ({ state }) => {
      if (state.dataUpdateCount + state.errorUpdateCount >= MAX_POLLS || isUnauthorized(state.error)) return false;
      return state.data || state.status === "error" ? POLL_MS : false;
    },
  });
  const sentIds = sent.map(({ id }) => id);
  const known = useLiveQuery(() => localDb.noteDocuments.bulkGet(sentIds), [sentIds.join()]);
  return new Map(known?.flatMap((entry) => (entry ? [[entry.saleNoteId, entry]] : [])));
}

/** The register has to be activated again: asking more changes nothing. */
const isUnauthorized = (error: unknown) => apiErrorStatus(error) === 401;
