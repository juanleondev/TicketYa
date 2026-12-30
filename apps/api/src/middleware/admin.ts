import { schema } from "@ticketya/db";
import { and, eq } from "drizzle-orm";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { createAuth } from "../lib/auth";
import { fail } from "../lib/errors";
import type { AppEnv } from "../types";

const ADMIN_ROLES = new Set(["owner", "admin"]);

const SAFE_METHODS = new Set(["GET", "HEAD"]);

/**
 * Writes must come from our own pages. `SameSite` cookies are not enough: every Worker under the
 * same workers.dev subdomain counts as the same site, and a form needs no CORS permission.
 */
function requireOwnOrigin(c: Context<AppEnv>): void {
  if (!SAFE_METHODS.has(c.req.method) && c.req.header("Origin") !== c.env.APP_URL) {
    fail(403, "Esta operación solo se puede hacer desde TicketYa.");
  }
}

/**
 * Authenticates the Better Auth session and checks that the user is an
 * owner or admin of the active organization (tenant). Sets `userId`, `user`,
 * `role` and `tenantId`.
 */
export async function authenticateAdmin(c: Context<AppEnv>): Promise<void> {
  requireOwnOrigin(c);
  const result = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers });
  if (!result) fail(401, "Inicia sesión para continuar.");
  const tenantId = result.session.activeOrganizationId;
  if (!tenantId) fail(403, "Crea o selecciona un negocio para continuar.");

  const membership = await c.get("db").query.member.findFirst({
    where: and(eq(schema.member.organizationId, tenantId), eq(schema.member.userId, result.user.id)),
    columns: { role: true },
  });
  // Better Auth stores multiple roles comma-separated.
  const roles = membership?.role.split(",").map((role) => role.trim()) ?? [];
  if (!roles.some((role) => ADMIN_ROLES.has(role))) {
    fail(403, "Necesitas permisos de administrador.");
  }

  c.set("userId", result.user.id);
  c.set("user", { id: result.user.id, name: result.user.name, email: result.user.email });
  c.set("role", membership?.role ?? "");
  c.set("tenantId", tenantId);
}

/** Admin panel routes: session with an active organization and role owner/admin. */
export const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  await authenticateAdmin(c);
  await next();
});
