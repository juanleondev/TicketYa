import type { AppType } from "@ticketya/erp-api";
import { hc, parseResponse } from "hono/client";

/** Starts the sign-in with the TicketYa account; it comes back to the home page. */
export const SIGN_IN_URL = "/api/auth/login";
/** The admin panel of TicketYa. */
export const TICKETYA_URL = "/api/auth/ticketya";

/** The API adds it to the address after a sign-in that worked. */
const SIGNED_IN = "signed-in";

/** Back from a sign-in that worked. Without a session even so, the browser keeps no cookies. */
export const justSignedIn = () => new URLSearchParams(window.location.search).has(SIGNED_IN);

/** Takes the mark out of the address, so that it is not there when this session ends. */
export function forgetSignIn(): void {
  if (!justSignedIn()) return;
  const url = new URL(window.location.href);
  url.searchParams.delete(SIGNED_IN);
  window.history.replaceState(null, "", url);
}

/**
 * Ends the session of the ERP and then, with a form that TicketYa accepts only from here, the one
 * open in TicketYa. The browser ends in its login page. Throws, with nothing done, if it fails.
 */
export async function signOut(): Promise<void> {
  const { next } = await parseResponse(hc<AppType>("/").api.auth["sign-out"].$post());
  // Back would show this page again from memory, with the data of whoever left.
  window.addEventListener("pageshow", (event) => event.persisted && window.location.reload());
  const form = document.createElement("form");
  form.method = "post";
  form.action = next;
  document.body.appendChild(form);
  form.submit();
}
