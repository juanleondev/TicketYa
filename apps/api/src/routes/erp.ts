import { Hono } from "hono";
import { z } from "zod";
import { createAuth } from "../lib/auth";
import { validate } from "../lib/validator";
import { createErpCode } from "../services/erp-sessions";
import type { AppEnv } from "../types";

/** Random value of the ERP that ties the answer to the browser that asked: 32 bytes in base64url. */
const authorizeQuerySchema = z.object({ state: z.string().regex(/^[\w-]{43}$/) });

export const erpRoutes = new Hono<AppEnv>()
  /** The browser arrives here from the ERP and goes back to it with a one-time code. */
  .get("/authorize", validate("query", authorizeQuerySchema), async (c) => {
    const { state } = c.req.valid("query");
    c.header("Cache-Control", "no-store");
    const result = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers });
    if (!result) {
      const next = `/api/v1/erp/authorize?${new URLSearchParams({ state })}`;
      return c.redirect(`/login?${new URLSearchParams({ next })}`);
    }
    const { id, userId, activeOrganizationId } = result.session;
    const code = await createErpCode(c.get("db"), { id, userId, tenantId: activeOrganizationId ?? null });
    // Always the configured ERP: a URL from the request could send the code to someone else.
    return c.redirect(`${c.env.ERP_APP_URL}/api/auth/callback?${new URLSearchParams({ code, state })}`);
  });
