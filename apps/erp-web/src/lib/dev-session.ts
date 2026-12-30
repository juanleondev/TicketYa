import { DEV_SESSION_HEADER, type Session } from "@ticketya/erp-api/session";

/** Cookie with a development session of its own (URI-encoded JSON): how the tests sign in. */
export const DEV_SESSION_COOKIE = "erp-dev-session";

/** Who you are in `pnpm dev` without that cookie: the owner of the first business of the seed. */
const DEMO_SESSION: Session = {
  tenantId: "demo-ferreteria",
  user: { id: "demo-owner", name: "Ana Demo" },
  roles: ["owner"],
  branches: "all",
};

export const encodeDevSession = (session: Session) => encodeURIComponent(JSON.stringify(session));

/**
 * Until task A6 adds the sign-in, `next dev` sends the API a development session. The API
 * accepts it only when it also runs in development (see `apps/erp-api/src/lib/session.ts`).
 */
export function addDevSession(headers: Headers): void {
  const cookie = headers
    .get("cookie")
    ?.split("; ")
    .find((pair) => pair.startsWith(`${DEV_SESSION_COOKIE}=`));
  headers.set(DEV_SESSION_HEADER, cookie?.slice(DEV_SESSION_COOKIE.length + 1) ?? encodeDevSession(DEMO_SESSION));
}
