import type { AppType } from "@ticketya/api";
import { hc } from "hono/client";

/** Typed client for the Hono API (same origin, cookies included). */
export const api = hc<AppType>("/", { init: { credentials: "include" } });
