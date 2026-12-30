import { createMiddleware } from "hono/factory";
import { BranchAccess } from "../lib/branch-access";
import { fail } from "../lib/errors";
import { resolveSession } from "../lib/resolve-session";
import { ACTING_AS_HEADER, actingAs, branchScope, type Role, SESSION_CHANGED_HEADER } from "../lib/session";
import type { AppEnv } from "../types";

/** Every `/api/v1` route: sets `session`, `tenantId` and `branches`, or answers 401, or 403 without a role in the ERP. */
export const requireSession = createMiddleware<AppEnv>(async (c, next) => {
  const session = await resolveSession(c);
  if (!session) fail(401, "Inicia sesión para continuar.");
  const expected = c.req.header(ACTING_AS_HEADER);
  if (expected && expected !== actingAs(session)) {
    c.header(SESSION_CHANGED_HEADER, "true");
    fail(409, "Entraste con otra cuenta en otra pestaña. Recarga la página para continuar.");
  }
  c.set("session", session);
  c.set("tenantId", session.tenantId);
  c.set("branches", new BranchAccess(branchScope(session)));
  await next();
});

/** Lets in the given roles, and always the owner. */
export function requireRole(...roles: Role[]) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const allowed = c.get("session").roles.some((role) => role === "owner" || roles.includes(role));
    if (!allowed) fail(403, "No tienes permiso para hacer esto.");
    await next();
  });
}
