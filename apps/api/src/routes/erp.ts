import { Hono } from "hono";
import { z } from "zod";
import { createAuth, getSession } from "../lib/auth";
import { fail } from "../lib/errors";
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
    const result = await getSession(c);
    if (!result) {
      const next = `/api/v1/erp/authorize?${new URLSearchParams({ state })}`;
      return c.redirect(`/login?${new URLSearchParams({ next })}`);
    }
    const { id, userId, activeOrganizationId } = result.session;
    const code = await createErpCode(c.get("db"), { id, userId, activeTenantId: activeOrganizationId ?? null });
    // The browser is navigating, so whoever cannot enter gets a page of the ERP that explains it.
    if (!code) return c.redirect(`${c.env.ERP_APP_URL}/login?error=no-erp`);
    // Always the configured ERP: a URL from the request could send the code to someone else.
    return c.redirect(`${c.env.ERP_APP_URL}/api/auth/callback?${new URLSearchParams({ code, state })}`);
  })
  /**
   * A form of the ERP, after ending its own session: "Salir" there ends the TicketYa session open in
   * this browser too, which may be newer than the one the ERP session came from.
   */
  .post("/sign-out", async (c) => {
    if (c.req.header("Origin") !== c.env.ERP_APP_URL) fail(403, "Esta operación solo se puede hacer desde el ERP.");
    const signedOut = await createAuth(c.env).api.signOut({ headers: c.req.raw.headers, returnHeaders: true });
    for (const cookie of signedOut.headers.getSetCookie()) c.header("Set-Cookie", cookie, { append: true });
    c.header("Cache-Control", "no-store");
    return c.redirect(`${c.env.ERP_APP_URL}/api/auth/login`, 303);
  });
