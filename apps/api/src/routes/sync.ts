import { zValidator } from "@hono/zod-validator";
import { syncPullQuerySchema, syncPushRequestSchema } from "@ticketya/shared";
import { Hono } from "hono";
import { requireTenant } from "../middleware/tenant";
import { pullProducts } from "../services/catalog";
import { pushSaleNotes } from "../services/sale-notes";
import type { AppEnv } from "../types";

export const syncRoutes = new Hono<AppEnv>()
  .use(requireTenant)
  .get("/pull", zValidator("query", syncPullQuerySchema), async (c) => {
    const query = c.req.valid("query");
    return c.json(await pullProducts(c.get("db"), c.get("tenantId"), query));
  })
  .post("/push", zValidator("json", syncPushRequestSchema), async (c) => {
    const { saleNotes } = c.req.valid("json");
    return c.json(await pushSaleNotes(c.get("db"), c.get("tenantId"), saleNotes));
  });
