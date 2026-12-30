import { createMiddleware } from "hono/factory";
import { sessionCookie } from "../lib/cookies";
import { fail } from "../lib/errors";
import type { AppEnv } from "../types";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Writes that use the session cookie must come from the ERP's own pages. `SameSite` is not enough:
 * every Worker under the same workers.dev subdomain counts as the same site.
 */
export const requireSameOrigin = createMiddleware<AppEnv>(async (c, next) => {
  const isWrite = !SAFE_METHODS.has(c.req.method);
  if (isWrite && sessionCookie.get(c) !== undefined && c.req.header("Origin") !== c.env.ERP_APP_URL) {
    fail(403, "Esta operación solo se puede hacer desde el ERP.");
  }
  await next();
});
