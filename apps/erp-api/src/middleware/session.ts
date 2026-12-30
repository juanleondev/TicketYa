import { createMiddleware } from "hono/factory";
import { fail } from "../lib/errors";
import { ACTING_AS_HEADER, actingAs, createSessionResolver, type Role } from "../lib/session";
import type { AppEnv } from "../types";

/** Every `/api/v1` route: sets `session` and `tenantId`, or answers 401. */
export const requireSession = createMiddleware<AppEnv>(async (c, next) => {
  const session = await createSessionResolver(c.env)(c.req.raw);
  if (!session) fail(401, "Inicia sesión para continuar.");
  const expected = c.req.header(ACTING_AS_HEADER);
  if (expected && expected !== actingAs(session)) {
    fail(409, "Entraste con otra cuenta en otra pestaña. Recarga la página para continuar.");
  }
  c.set("session", session);
  c.set("tenantId", session.tenantId);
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
