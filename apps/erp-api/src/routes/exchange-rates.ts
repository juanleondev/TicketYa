import { limaDateSchema, type OkResponse } from "@ticketya/shared";
import { Hono } from "hono";
import { z } from "zod";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireRole } from "../middleware/session";
import {
  type ExchangeRateResponse,
  type ListExchangeRatesResponse,
  listExchangeRatesQuerySchema,
  type RateForDateResponse,
  saveExchangeRateRequestSchema,
} from "../schemas/exchange-rates";
import { deleteRate, getRate, listRates, saveRate } from "../services/exchange-rates";
import type { AppEnv } from "../types";

const dateParam = validate("param", z.object({ date: limaDateSchema }));
const OK: OkResponse = { ok: true };

export const exchangeRateRoutes = new Hono<AppEnv>()
  .get("/", validate("query", listExchangeRatesQuerySchema), async (c) => {
    const body: ListExchangeRatesResponse = await listRates(c.get("db"), c.get("tenantId"), c.req.valid("query"));
    return c.json(body);
  })
  .get("/:date", dateParam, async (c) => {
    const body: RateForDateResponse = await getRate(c.get("db"), c.get("tenantId"), c.req.valid("param").date);
    return c.json(body);
  })
  .put("/:date", requireRole("accountant"), dateParam, validate("json", saveExchangeRateRequestSchema), async (c) => {
    const body = await write<ExchangeRateResponse>(c, async (w) => ({
      rate: await saveRate(w, c.req.valid("param").date, c.req.valid("json")),
    }));
    return c.json(body);
  })
  .delete("/:date", requireRole("accountant"), dateParam, async (c) => {
    return c.json(await write(c, (w) => deleteRate(w, c.req.valid("param").date).then(() => OK)));
  });
