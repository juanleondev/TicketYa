import { Hono } from "hono";
import { type SendJob, trySendSoon } from "../lib/send-queue";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import { type SunatAccountResponse, saveSunatAccountRequestSchema } from "../schemas/sunat-account";
import { deleteSunatAccount, getSunatAccount, openCertificate, saveSunatAccount } from "../services/sunat-account";
import { wakeDocuments, wakeGuides } from "../services/sunat-sending";
import type { AppEnv } from "../types";

/** The certificate and the SOL login of the business. Only its owner, and nobody reads the secrets back. */
export const sunatAccountRoutes = new Hono<AppEnv>()
  .use(requireRole("owner"))
  .get("/", async (c) => {
    const body: SunatAccountResponse = { sunatAccount: await getSunatAccount(c.get("db"), c.env, c.get("tenantId")) };
    return c.json(body);
  })
  .put("/", validate("json", saveSunatAccountRequestSchema), async (c) => {
    const request = c.req.valid("json");
    const opened = openCertificate(request);
    // A repeated request gets the same documents: their messages may be what was missing.
    const { jobs, ...body } = await write<SunatAccountResponse & { jobs: SendJob[] }>(
      c,
      async (w) => {
        const sunatAccount = await saveSunatAccount(w, c.env, request, opened);
        return { sunatAccount, jobs: [...(await wakeDocuments(w)), ...(await wakeGuides(w))] };
      },
      { hashKey: c.env.ERP_SECRETS_KEY },
    );
    await trySendSoon(c.env, jobs);
    return c.json(body);
  })
  .delete("/", async (c) => {
    const body = await write(c, async (w) => {
      await deleteSunatAccount(w);
      return { sunatAccount: null };
    });
    return c.json(body);
  });
