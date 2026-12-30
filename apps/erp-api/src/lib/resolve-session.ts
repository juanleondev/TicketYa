import type { Context } from "hono";
import { findUserRoles } from "../services/users";
import type { AppEnv } from "../types";
import { sessionCookie } from "./cookies";
import { fail } from "./errors";
import { DEV_SESSION_HEADER, devSessionsEnabled, type Role, readDevSession, type Session } from "./session";
import { ticketya } from "./ticketya";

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
