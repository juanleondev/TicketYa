import { Hono } from "hono";
import { ticketya } from "../lib/ticketya";
import { requireRole } from "../middleware/session";
import type { StoresResponse } from "../schemas/stores";
import type { AppEnv } from "../types";

/** The TicketYa stores a branch can be linked to. They are managed there. */
export const storeRoutes = new Hono<AppEnv>().use(requireRole("owner")).get("/", async (c) => {
  const body: StoresResponse = { stores: await ticketya(c.env).listStores(c.get("tenantId")) };
  return c.json(body);
});
