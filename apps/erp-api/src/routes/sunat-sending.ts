import { Hono } from "hono";
import { trySendSoon } from "../lib/send-queue";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import type { SunatSendingResponse } from "../schemas/sunat-sending";
import { getSending, resumeSending } from "../services/sunat-sending";
import type { AppEnv } from "../types";

/** The sending of the whole business. That of one document is under `/sales-documents`. */
export const sunatSendingRoutes = new Hono<AppEnv>()
  .use(requireRole("owner"))
  .get("/", async (c) => {
    const body: SunatSendingResponse = { sending: await getSending(c.get("db"), c.get("tenantId")) };
    return c.json(body);
  })
  .post("/resume", async (c) => {
    const { jobs } = await write(c, async (w) => ({ jobs: await resumeSending(w) }));
    await trySendSoon(c.env, jobs);
    const body: SunatSendingResponse = { sending: await getSending(c.get("db"), c.get("tenantId")) };
    return c.json(body);
  })
  .post("/guides/resume", async (c) => {
    const { jobs } = await write(c, async (w) => ({ jobs: await resumeSending(w, "guides") }));
    await trySendSoon(c.env, jobs);
    const body: SunatSendingResponse = { sending: await getSending(c.get("db"), c.get("tenantId")) };
    return c.json(body);
  });
