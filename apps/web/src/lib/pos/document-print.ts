import type { InferResponseType } from "hono/client";
import { apiErrorMessage, apiErrorStatus, parseResponse, posApi } from "../api";
import { type LocalSaleNote, localDb } from "../local-db";

type PrintRoute = ReturnType<typeof posApi>["api"]["v1"]["pos"]["sale-notes"][":id"]["document"]["print"]["$post"];
type PrintAnswer = InferResponseType<PrintRoute, 200>;
/** A boleta or factura with everything its paper needs. */
export type PrintableDocument = Extract<PrintAnswer, { status: "ready" }>["document"];
/** `offline`: the question never reached the server. */
export type DocumentAnswer = PrintAnswer | { status: "offline" };

/** Longer than the server waits for the ERP. */
const REQUEST_TIMEOUT_MS = 8000;
/** How long a sale waits for its document before the seller is told to print it later. */
export const DOCUMENT_WAIT_MS = 12_000;
const RETRY_MS = 1000;

const NOT_RECORDED: Partial<Record<LocalSaleNote["syncStatus"], string>> = {
  rejected: "El servidor no aceptó esta nota, así que no tiene comprobante. Revísala en Historial.",
  held: "Esta nota está por revisar, porque otra ya tiene su número. Su comprobante saldrá cuando un administrador la registre.",
  discarded: "Un administrador descartó esta nota, así que no tiene comprobante.",
};

/** Asks for the document of a sale. When it is `ready`, it already counts as given to the customer: print it. Never rejects. */
export async function askDocument(noteId: string, sellerId: string, signal?: AbortSignal): Promise<DocumentAnswer> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    const status = (await localDb.saleNotes.get(noteId))?.syncStatus;
    const reason = status && NOT_RECORDED[status];
    if (reason) return { status: "refused", reason };
    return await parseResponse(
      posApi().api.v1.pos["sale-notes"][":id"].document.print.$post(
        { param: { id: noteId }, json: { sellerId } },
        { init: { signal: signal ? AbortSignal.any([signal, timeout]) : timeout } },
      ),
    );
  } catch (error) {
    if (timeout.aborted || signal?.aborted) return { status: "unavailable" };
    const code = apiErrorStatus(error);
    if (code === undefined) return { status: "offline" };
    // Not there yet: the note is still in this register's outbox.
    if (code === 404 && (await localDb.saleNotes.get(noteId))?.syncStatus === "pending") return { status: "pending" };
    return code >= 500 ? { status: "unavailable" } : { status: "refused", reason: apiErrorMessage(error) };
  }
}

/** Asks again while it may still come soon. Null when it did not come in time, or when it was aborted. */
export async function waitForDocument(
  ask: () => Promise<DocumentAnswer>,
  signal: AbortSignal,
  { waitMs = DOCUMENT_WAIT_MS, retryMs = RETRY_MS } = {},
): Promise<Extract<DocumentAnswer, { status: "ready" | "refused" }> | null> {
  const deadline = Date.now() + waitMs;
  while (!signal.aborted) {
    const answer = await ask();
    if (signal.aborted) return null;
    if (answer.status === "ready" || answer.status === "refused") return answer;
    if (answer.status === "offline" || Date.now() + retryMs > deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, retryMs));
  }
  return null;
}
