import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import { idParamSchema } from "../schemas/fields";
import { createIgvRateRequestSchema, type IgvRateResponse, type IgvRatesResponse } from "../schemas/igv-rates";
import { createIgvRate, deleteIgvRate, listIgvRates } from "../services/igv-rates";
import type { AppEnv } from "../types";

export const igvRateRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const body: IgvRatesResponse = await listIgvRates(c.get("db"), c.get("tenantId"));
    return c.json(body);
  })
  .post("/", requireRole("owner"), validate("json", createIgvRateRequestSchema), async (c) => {
    const body = await write<IgvRateResponse>(c, async (w) => ({ rate: await createIgvRate(w, c.req.valid("json")) }));
    return c.json(body, 201);
  })
  .delete("/:id", requireRole("owner"), validate("param", idParamSchema), async (c) => {
    const body = await write<IgvRateResponse>(c, async (w) => ({
      rate: await deleteIgvRate(w, c.req.valid("param").id),
    }));
    return c.json(body);
  });
