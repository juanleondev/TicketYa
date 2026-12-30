import { Hono } from "hono";
import type { AppEnv } from "../types";

/** The session, for the web app to know the user, the tenant and what to show. */
export const meRoutes = new Hono<AppEnv>().get("/", (c) => c.json(c.get("session")));
