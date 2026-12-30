import type { AppType } from "@ticketya/erp-api";
import { hc, parseResponse } from "hono/client";

/** Starts the sign-in with the TicketYa account; it comes back to the home page. */
export const SIGN_IN_URL = "/api/auth/login";
/** The admin panel of TicketYa. */
export const TICKETYA_URL = "/api/auth/ticketya";

const ATTEMPT_KEY = "erp-sign-in-attempt";
const ATTEMPT_MS = 15_000;

/**
 * Goes to sign in, once: if this tab is back without a session a moment later (a browser that
 * keeps no cookies), it answers false instead of going round in circles.
 */
export function startSignIn(): boolean {
  const last = Number(sessionStorage.getItem(ATTEMPT_KEY));
  if (Date.now() - last < ATTEMPT_MS) return false;
  sessionStorage.setItem(ATTEMPT_KEY, String(Date.now()));
  window.location.replace(SIGN_IN_URL);
  return true;
}

export const clearSignInAttempt = () => sessionStorage.removeItem(ATTEMPT_KEY);

/**
 * Ends the session of the ERP and then, with a form that TicketYa accepts only from here, the one
 * open in TicketYa. The browser ends in its login page. Throws, with nothing done, if it fails.
 */
export async function signOut(): Promise<void> {
  const { next } = await parseResponse(hc<AppType>("/").api.auth["sign-out"].$post());
  clearSignInAttempt();
  const form = document.createElement("form");
  form.method = "post";
  form.action = next;
  document.body.appendChild(form);
  form.submit();
}
