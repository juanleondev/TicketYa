import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { createAuth } from "../lib/auth";
import type { AppEnv } from "../types";

/**
 * Requires a Better Auth session with an active organization (tenant).
 * Every tenant-scoped query must filter by `c.get("tenantId")`.
 */
export const requireTenant = createMiddleware<AppEnv>(async (c, next) => {
  const result = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers });
  if (!result) {
    throw new HTTPException(401, { message: "Not authenticated" });
  }
  const tenantId = result.session.activeOrganizationId;
  if (!tenantId) {
    throw new HTTPException(403, { message: "No active organization" });
  }
  c.set("userId", result.user.id);
  c.set("tenantId", tenantId);
  await next();
});
