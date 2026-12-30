import type { AppType } from "@ticketya/erp-api";
import {
  ACTING_AS_HEADER,
  actingAs,
  NOT_SAVED_HEADER,
  SESSION_CHANGED_HEADER,
  type Session,
} from "@ticketya/erp-api/session";
import { DetailedError, hc, parseResponse } from "hono/client";

/**
 * Typed client of the ERP API (Hono RPC). Same origin: `/api/*` is proxied to its Worker. Use
 * `parseResponse(api.x.$get())` to get the typed body or a thrown `DetailedError`, and
 * `apiErrorMessage` to show it.
 *
 * Screens use the client of `useWorkspace()`, tied to the session they were opened with.
 */
export function createApi(session?: Session) {
  return hc<AppType>("/", { headers: session ? sessionHeaders(session) : {} }).api.v1;
}

/** What a customer opens with the link of a document, without a session. */
export const publicApi = () => hc<AppType>("/").api["public-documents"];

export type Api = ReturnType<typeof createApi>;

/** Makes the API refuse the request if the session has changed since. */
export const sessionHeaders = (session: Session) => ({ [ACTING_AS_HEADER]: actingAs(session) });

export { parseResponse };

/** HTTP status of a failed `parseResponse`, or undefined for network errors. */
export function apiErrorStatus(error: unknown): number | undefined {
  return error instanceof DetailedError && typeof error.statusCode === "number" ? error.statusCode : undefined;
}

/**
 * Whether an answer to a request with an `Idempotency-Key` says that nothing was saved. `again`: an earlier
 * try got no answer, so an error now says nothing about that one unless the API does.
 */
export function provesNotSaved({ status, headers }: { status: number; headers: Headers }, again: boolean): boolean {
  if (headers.has(NOT_SAVED_HEADER)) return true;
  // Any other 409 may come while the same request, resent by the browser, is still being saved.
  return !again && status >= 400 && status < 500 && (status !== 409 || headers.has(SESSION_CHANGED_HEADER));
}

/** A mistake in what the user entered, found before sending it. Its message is for them. */
export class InputError extends Error {}

/** What to tell the user about a failed request. The API already writes its errors in Spanish. */
export function apiErrorMessage(error: unknown): string {
  if (error instanceof DetailedError) {
    const data = (error.detail as { data?: unknown } | undefined)?.data;
    if (data && typeof data === "object" && "error" in data && typeof data.error === "string") return data.error;
  }
  if (error instanceof InputError) return error.message;
  // fetch rejects with a TypeError when the network is down.
  if (error instanceof TypeError) return "No hay conexión con el servidor. Revisa tu internet.";
  return "Ocurrió un error inesperado. Inténtalo de nuevo.";
}

/** Retries what may work a moment later: never a request the API understood and refused. */
export function shouldRetry(failures: number, error: unknown): boolean {
  const status = apiErrorStatus(error);
  return failures < 2 && (status === undefined || status >= 500);
}
