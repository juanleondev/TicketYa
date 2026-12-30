import { Hono } from "hono";
import { type SendJob, trySendSoon } from "../lib/send-queue";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import { type SunatGuideAccountResponse, saveSunatGuideAccountRequestSchema } from "../schemas/sunat-guide-account";
import { deleteSunatGuideAccount, getSunatGuideAccount, saveSunatGuideAccount } from "../services/sunat-guide-account";
import { wakeGuides } from "../services/sunat-sending";
import type { AppEnv } from "../types";

/** The credentials of SUNAT's service of guides. Only the owner, and nobody reads the secret back. */
export const sunatGuideAccountRoutes = new Hono<AppEnv>()
  .use(requireRole("owner"))
  .get("/", async (c) => {
    const body: SunatGuideAccountResponse = {
      sunatGuideAccount: await getSunatGuideAccount(c.get("db"), c.env, c.get("tenantId")),
    };
    return c.json(body);
  })
  .put("/", validate("json", saveSunatGuideAccountRequestSchema), async (c) => {
    const request = c.req.valid("json");
    const { jobs, ...body } = await write<SunatGuideAccountResponse & { jobs: SendJob[] }>(
      c,
      async (w) => ({
        sunatGuideAccount: await saveSunatGuideAccount(w, c.env, request),
        jobs: await wakeGuides(w),
      }),
      { hashKey: c.env.ERP_SECRETS_KEY },
    );
    await trySendSoon(c.env, jobs);
    return c.json(body);
  })
  .delete("/", async (c) => {
    const body = await write(c, async (w) => {
      await deleteSunatGuideAccount(w);
      return { sunatGuideAccount: null };
    });
    return c.json(body);
  });
