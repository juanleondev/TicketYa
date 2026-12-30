import { DEV_SESSION_HEADER, type Session } from "@ticketya/erp-api/session";

/** Cookie with a development session (URI-encoded JSON): how most tests sign in. */
export const DEV_SESSION_COOKIE = "erp-dev-session";

export const encodeDevSession = (session: Session) => encodeURIComponent(JSON.stringify(session));

/**
 * With that cookie, `next dev` sends the API a development session instead of the real one. The API
 * accepts it only when it also runs in development (see `apps/erp-api/src/lib/session.ts`).
 */
export function addDevSession(headers: Headers): void {
  const cookie = headers
    .get("cookie")
    ?.split("; ")
    .find((pair) => pair.startsWith(`${DEV_SESSION_COOKIE}=`));
  if (cookie) headers.set(DEV_SESSION_HEADER, cookie.slice(DEV_SESSION_COOKIE.length + 1));
}
