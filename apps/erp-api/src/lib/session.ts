import { z } from "zod";
import type { Bindings } from "../types";

export const ROLES = ["owner", "sales", "warehouse", "accountant"] as const;

export const sessionSchema = z.object({
  /** Organization id in TicketYa. */
  tenantId: z.string().min(1),
  /** User in TicketYa. */
  user: z.object({ id: z.string().min(1), name: z.string() }),
  roles: z.array(z.enum(ROLES)).min(1),
});

export type Role = (typeof ROLES)[number];
export type Session = z.infer<typeof sessionSchema>;

/**
 * Header with the session a screen was opened with. The cookie is shared by all tabs, so signing in
 * as someone else in one of them would make the others save their work in the wrong business, or
 * under another user's name. With this header, the API refuses instead.
 */
export const ACTING_AS_HEADER = "x-erp-acting-as";

export const actingAs = ({ tenantId, user }: Session) => encodeURIComponent(JSON.stringify([tenantId, user.id]));

/** Who sent the request, or null without a valid session. */
export type SessionResolver = (request: Request) => Promise<Session | null>;

/** Header of a development session: URI-encoded JSON of a `Session`. */
export const DEV_SESSION_HEADER = "x-erp-dev-session";

/**
 * Development sessions trust whatever the client says, so they need two things that a deployed
 * Worker never has together: `ERP_ENV` "development" (staging and production set their own) and
 * `ERP_DEV_SESSIONS`, which is not in `wrangler.jsonc` and so is missing even if someone deploys
 * the top-level configuration by mistake.
 */
export function devSessionsEnabled(env: Bindings): boolean {
  return env.ERP_ENV === "development" && env.ERP_DEV_SESSIONS === "on";
}

const resolveDevSession: SessionResolver = async (request) => {
  const header = request.headers.get(DEV_SESSION_HEADER);
  if (!header) return null;
  try {
    return sessionSchema.parse(JSON.parse(decodeURIComponent(header)));
  } catch {
    return null;
  }
};

/** The one place that decides how a request is authenticated. Task A6 adds the real sign-in here. */
export function createSessionResolver(env: Bindings): SessionResolver {
  if (devSessionsEnabled(env)) return resolveDevSession;
  return async () => null;
}
