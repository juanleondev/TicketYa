import { type Context, Hono } from "hono";
import { sessionCookie, stateCookie } from "../lib/cookies";
import { ticketya } from "../lib/ticketya";
import type { AppEnv } from "../types";

/** 43 characters, as TicketYa expects: the first one tells a first attempt from a second one. */
const FIRST = "f";
const RETRY = "r";
const FIRST_STATE = /^f[\w-]{42}$/;

function randomState(attempt: typeof FIRST | typeof RETRY): string {
  return (
    attempt +
    Buffer.from(crypto.getRandomValues(new Uint8Array(32)))
      .toString("base64url")
      .slice(0, 42)
  );
}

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
    const retry = c.req.query("retry") !== undefined;
    const state = !retry && current && FIRST_STATE.test(current) ? current : randomState(retry ? RETRY : FIRST);
    stateCookie.set(c, state);
    return c.redirect(`${c.env.TICKETYA_APP_URL}/api/v1/erp/authorize?${new URLSearchParams({ state })}`);
  })
  .get("/callback", async (c) => {
    const { code, state } = c.req.query();
    // Without this check, a link could sign someone in to the account of whoever made it.
    if (!code || !state || state !== stateCookie.get(c)) {
      // Also someone who took longer than the cookie to sign in, or two tabs that asked at once.
      // They are signed in to TicketYa by now, so starting over takes them in. Only once: a browser
      // that keeps no cookies always ends here.
      return state?.startsWith(FIRST) ? c.redirect("/api/auth/login?retry") : refused(c, "expired");
    }
    let token: string | null;
    try {
      token = await ticketya(c.env).redeemCode(code);
    } catch {
      // `ticketya` logged it.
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
