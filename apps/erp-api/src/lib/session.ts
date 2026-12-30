import { ROLES, type Role } from "@ticketya/erp-db/roles";
import type { Context } from "hono";
import { z } from "zod";
import { findUserRoles } from "../services/users";
import type { AppEnv, Bindings } from "../types";
import { sessionCookie } from "./cookies";
import { fail } from "./errors";
import { ticketya } from "./ticketya";

export const sessionSchema = z.object({
  /** Organization id in TicketYa. */
  tenantId: z.string().min(1),
  /** User in TicketYa. */
  user: z.object({ id: z.string().min(1), name: z.string() }),
  roles: z.array(z.enum(ROLES)).min(1),
});

export type { Role };
export type Session = z.infer<typeof sessionSchema>;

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

function readDevSession(header: string): Session | null {
  try {
    return sessionSchema.parse(JSON.parse(decodeURIComponent(header)));
  } catch {
    return null;
  }
}

/**
 * The one place that decides how a request is authenticated. Null without a valid session. Nothing
 * is cached: signing out, leaving the business or losing a role counts from the next request.
 */
export async function resolveSession(c: Context<AppEnv>): Promise<Session | null> {
  const devSession = devSessionsEnabled(c.env) ? c.req.header(DEV_SESSION_HEADER) : undefined;
  if (devSession !== undefined) return readDevSession(devSession);

  const token = sessionCookie.get(c);
  if (!token) return null;
  const identity = await ticketya(c.env).getIdentity(token);
  if (!identity) return null;
  const { tenantId, user, isOwner } = identity;
  const roles: Role[] = isOwner ? ["owner"] : await findUserRoles(c.get("db"), tenantId, user.id);
  if (roles.length === 0) fail(403, "Todavía no tienes acceso al ERP. Pídeselo al dueño del negocio.");
  return { tenantId, user, roles };
}
