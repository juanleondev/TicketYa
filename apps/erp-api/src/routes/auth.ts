import { Hono } from "hono";
import { sessionCookie, stateCookie } from "../lib/cookies";
import { fail } from "../lib/errors";
import { ticketya } from "../lib/ticketya";
import type { AppEnv } from "../types";

function randomState(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

/** Sign-in with the TicketYa account (docs/ERP.md, section 6). The browser navigates to the first two. */
export const authRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  })
  .get("/login", (c) => {
    // Two tabs that sign in at once share the value, so the first to finish does not break the other.
    const state = stateCookie.get(c) ?? randomState();
    stateCookie.set(c, state);
    return c.redirect(`${c.env.TICKETYA_APP_URL}/api/v1/erp/authorize?${new URLSearchParams({ state })}`);
  })
  .get("/callback", async (c) => {
    const { code, state } = c.req.query();
    // Without this check, a link could sign someone in to the account of whoever made it.
    if (!code || !state || state !== stateCookie.get(c)) {
      fail(400, "No pudimos completar tu ingreso. Vuelve a entrar al ERP.");
    }
    const token = await ticketya(c.env).redeemCode(code);
    if (!token) fail(400, "Este ingreso ya venció. Vuelve a entrar al ERP.");
    sessionCookie.set(c, token);
    return c.redirect("/");
  })
  /** Also ends the TicketYa session. Can be repeated. */
  .post("/sign-out", async (c) => {
    const token = sessionCookie.get(c);
    if (token) await ticketya(c.env).signOut(token);
    sessionCookie.clear(c);
    return c.json({ ok: true as const });
  });
