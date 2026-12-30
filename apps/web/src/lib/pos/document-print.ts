import type { InferResponseType } from "hono/client";
import { apiErrorMessage, apiErrorStatus, apiErrorText, parseResponse, posApi } from "../api";
import { type LocalSaleNote, localDb } from "../local-db";
import { runSync } from "./sync-engine";

type DocumentRoutes = ReturnType<typeof posApi>["api"]["v1"]["pos"]["sale-notes"][":id"]["document"];
type PrintAnswer = InferResponseType<DocumentRoutes["print"]["$post"], 200>;
/** A boleta or factura with everything its paper needs. */
export type PrintableDocument = Extract<PrintAnswer, { status: "ready" }>["document"];
/** `offline`: the question never reached the server. */
export type DocumentAnswer = PrintAnswer | { status: "offline" };
export type LinkAnswer = InferResponseType<DocumentRoutes["share"]["$post"], 200> | { status: "offline" };
type NoDocument = { status: "unavailable" | "offline" | "pending" } | { status: "refused"; reason: string };

/** Longer than the server waits for the ERP. */
const REQUEST_TIMEOUT_MS = 8000;
/** How long a sale waits for its document before the seller is told to print it later. */
export const DOCUMENT_WAIT_MS = 12_000;
const RETRY_MS = 1000;
/** Less would give up answers that are on their way. */
const MIN_REQUEST_MS = 2000;

const NOT_RECORDED: Partial<Record<LocalSaleNote["syncStatus"], string>> = {
  rejected: "El servidor no aceptó esta nota, así que no tiene comprobante. Revísala en Historial.",
  held: "Esta nota está por revisar, porque otra ya tiene su número. Su comprobante saldrá cuando un administrador la registre.",
  discarded: "Un administrador descartó esta nota, así que no tiene comprobante.",
};

const statusOf = async (noteId: string) => (await localDb.saleNotes.get(noteId))?.syncStatus;

/**
 * Asks for the document of a sale. When it is `ready`, it already counts as given to the customer: print it. With
 * `onlyCheck` it is `available` instead, and does not count. Never rejects.
 */
export const askDocument = (
  noteId: string,
  sellerId: string,
  { onlyCheck, ...limits }: { signal?: AbortSignal; onlyCheck?: boolean; timeoutMs?: number } = {},
): Promise<DocumentAnswer> =>
  askAbout(noteId, limits, (signal) =>
    parseResponse(
      posApi().api.v1.pos["sale-notes"][":id"].document.print.$post(
        { param: { id: noteId }, json: { sellerId, onlyCheck } },
        { init: { signal } },
      ),
    ),
  );

/** A link with which the customer opens it. When it is `ready`, it counts as given too. Never rejects. */
export const askDocumentLink = (noteId: string, sellerId: string): Promise<LinkAnswer> =>
  askAbout(noteId, {}, (signal) =>
    parseResponse(
      posApi().api.v1.pos["sale-notes"][":id"].document.share.$post(
        { param: { id: noteId }, json: { sellerId } },
        { init: { signal } },
      ),
    ),
  );

async function askAbout<T>(
  noteId: string,
  { signal, timeoutMs = REQUEST_TIMEOUT_MS }: { signal?: AbortSignal; timeoutMs?: number },
  ask: (signal: AbortSignal) => Promise<T>,
): Promise<T | NoDocument> {
  if (signal?.aborted) return { status: "unavailable" };
  // By hand: older iPads have no `AbortSignal.any`.
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, timeoutMs);
  signal?.addEventListener("abort", abort);
  // Before asking: the note may arrive while the answer is on its way.
  let status: LocalSaleNote["syncStatus"] | undefined;
  try {
    status = await statusOf(noteId);
    const reason = status && NOT_RECORDED[status];
    if (reason) return { status: "refused", reason };
    return await ask(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) return { status: "unavailable" };
    const code = apiErrorStatus(error);
    if (code === undefined) return { status: "offline" };
    if (code === 404 && status === "pending") return { status: "pending" };
    if (code >= 500) return { status: "unavailable" };
    // Of a deactivated register too, where the general message only talks about permissions.
    return { status: "refused", reason: apiErrorText(error) ?? apiErrorMessage(error) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/** Sends a note that waits in the outbox. Not until the sync ends: it may go on for long with the catalog. */
export async function sendNoteFirst(noteId: string): Promise<void> {
  let ended = false;
  void runSync().finally(() => {
    ended = true;
  });
  const deadline = Date.now() + REQUEST_TIMEOUT_MS;
  while (!ended && Date.now() < deadline && (await statusOf(noteId).catch(() => null)) === "pending") {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Asks again while it may still come soon. Null when it did not come in time, or when it was aborted. */
export async function waitForDocument(
  ask: (timeoutMs: number) => Promise<DocumentAnswer>,
  signal: AbortSignal,
  { waitMs = DOCUMENT_WAIT_MS, retryMs = RETRY_MS } = {},
): Promise<Extract<DocumentAnswer, { status: "ready" | "available" | "refused" }> | null> {
  const deadline = Date.now() + waitMs;
  while (!signal.aborted) {
    const answer = await ask(Math.min(REQUEST_TIMEOUT_MS, Math.max(MIN_REQUEST_MS, deadline - Date.now())));
    if (signal.aborted) return null;
    if (answer.status === "ready" || answer.status === "available" || answer.status === "refused") return answer;
    if (answer.status === "offline" || Date.now() + retryMs > deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, retryMs));
  }
  return null;
}
