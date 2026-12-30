import { type Context, Hono } from "hono";
import { sessionCookie, stateCookie } from "../lib/cookies";
import { ticketya } from "../lib/ticketya";
import type { AppEnv } from "../types";

function randomState(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

/** What TicketYa accepts. */
const STATE = /^[\w-]{43}$/;

/**
 * Why nobody entered. The browser is navigating, so it gets a page of the ERP instead of JSON.
 * TicketYa sends its own reason, `no-erp`, to the same page.
 */
const refused = (c: Context<AppEnv>, error: "expired" | "unavailable") => c.redirect(`/login?error=${error}`);

/** Sign-in with the TicketYa account (docs/ERP.md, section 6). The browser navigates to the first two. */
export const authRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  })
  .get("/login", (c) => {
    // Two tabs that sign in at once share the value, so the first to finish does not break the other.
    const current = stateCookie.get(c);
    const state = current && STATE.test(current) ? current : randomState();
    stateCookie.set(c, state);
    return c.redirect(`${c.env.TICKETYA_APP_URL}/api/v1/erp/authorize?${new URLSearchParams({ state })}`);
  })
  .get("/callback", async (c) => {
    const { code, state } = c.req.query();
    // Without this check, a link could sign someone in to the account of whoever made it.
    if (!code || !state || state !== stateCookie.get(c)) return refused(c, "expired");
    let token: string | null;
    try {
      token = await ticketya(c.env).redeemCode(code);
    } catch (error) {
      console.error(error);
      return refused(c, "unavailable");
    }
    if (!token) return refused(c, "expired");
    sessionCookie.set(c, token);
    // The web app takes the mark out. With it and no session, the browser keeps no cookies.
    return c.redirect("/?signed-in=1");
  })
  /** To TicketYa's own pages. Its address is configuration of this Worker only. */
  .get("/ticketya", (c) => c.redirect(`${c.env.TICKETYA_APP_URL}/admin`))
  /**
   * Also ends the TicketYa session this one came from. Can be repeated. The browser then submits a
   * form to `next`, which ends the one open in TicketYa now and comes back to sign in.
   */
  .post("/sign-out", async (c) => {
    const token = sessionCookie.get(c);
    if (token) await ticketya(c.env).signOut(token);
    sessionCookie.clear(c);
    return c.json({ next: `${c.env.TICKETYA_APP_URL}/api/v1/erp/sign-out` });
  });
