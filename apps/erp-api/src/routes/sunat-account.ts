import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import { type SunatAccountResponse, saveSunatAccountRequestSchema } from "../schemas/sunat-account";
import { deleteSunatAccount, getSunatAccount, openCertificate, saveSunatAccount } from "../services/sunat-account";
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
    const body = await write<SunatAccountResponse>(
      c,
      async (w) => ({ sunatAccount: await saveSunatAccount(w, c.env, request, opened) }),
      { hashKey: c.env.ERP_SECRETS_KEY },
    );
    return c.json(body);
  })
  .delete("/", async (c) => {
    const body = await write(c, async (w) => {
      await deleteSunatAccount(w);
      return { sunatAccount: null };
    });
    return c.json(body);
  });
