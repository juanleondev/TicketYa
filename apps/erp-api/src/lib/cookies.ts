import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppEnv } from "../types";

/**
 * Cookies of this host only. `__Host-` stops another Worker under the same workers.dev subdomain
 * from planting its own. Browsers require HTTPS for it, so local development goes without. The
 * names differ from TicketYa's, because localhost:3000 and localhost:3001 share their cookies.
 */
function hostCookie(name: string, maxAge: number) {
  const prefix = (c: Context<AppEnv>) => (c.env.ERP_APP_URL.startsWith("https://") ? "host" : undefined);
  return {
    get: (c: Context<AppEnv>) => getCookie(c, name, prefix(c)),
    set: (c: Context<AppEnv>, value: string) =>
      setCookie(c, name, value, { prefix: prefix(c), path: "/", httpOnly: true, sameSite: "Lax", maxAge }),
    clear: (c: Context<AppEnv>) => deleteCookie(c, name, { prefix: prefix(c), path: "/", secure: !!prefix(c) }),
  };
}

const MINUTE = 60;

/** Session token. It works for as long as the TicketYa session, whatever the cookie says. */
export const sessionCookie = hostCookie("ticketya_erp", 30 * 24 * 60 * MINUTE);
/** Random value that ties the answer of TicketYa to the browser that asked to sign in. */
export const stateCookie = hostCookie("ticketya_erp_state", 15 * MINUTE);
