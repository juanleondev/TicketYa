import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import { type SunatGuideAccountResponse, saveSunatGuideAccountRequestSchema } from "../schemas/sunat-guide-account";
import { deleteSunatGuideAccount, getSunatGuideAccount, saveSunatGuideAccount } from "../services/sunat-guide-account";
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
    const body = await write<SunatGuideAccountResponse>(
      c,
      async (w) => ({ sunatGuideAccount: await saveSunatGuideAccount(w, c.env, request) }),
      { hashKey: c.env.ERP_SECRETS_KEY },
    );
    return c.json(body);
  })
  .delete("/", async (c) => {
    const body = await write(c, async (w) => {
      await deleteSunatGuideAccount(w);
      return { sunatGuideAccount: null };
    });
    return c.json(body);
  });
