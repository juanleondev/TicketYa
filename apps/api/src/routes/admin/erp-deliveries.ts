import type { ErpDeliveriesChangedResponse, ErpDeliveriesResponse, ErpDeliverySummary } from "@ticketya/shared";
import {
  decideErpDeliveriesRequestSchema,
  erpDeliveriesQuerySchema,
  resendErpDeliveriesRequestSchema,
} from "@ticketya/shared";
import { Hono } from "hono";
import { validate } from "../../lib/validator";
import { decideDeliveries, getDeliverySummary, listDeliveries, resendDeliveries } from "../../services/erp-deliveries";
import { deliverSales } from "../../services/erp-delivery";
import type { AppEnv } from "../../types";

/** Sales and voids the ERP does not have yet, and why. */
export const erpDeliveryRoutes = new Hono<AppEnv>()
  .get("/summary", async (c) => {
    const body: ErpDeliverySummary = await getDeliverySummary(c.get("db"), c.get("tenantId"));
    return c.json(body);
  })
  .get("/", validate("query", erpDeliveriesQuerySchema), async (c) => {
    const body: ErpDeliveriesResponse = await listDeliveries(c.get("db"), c.get("tenantId"), c.req.valid("query"));
    return c.json(body);
  })
  .post("/resend", validate("json", resendErpDeliveriesRequestSchema), async (c) => {
    const { ids } = c.req.valid("json");
    const changed = await resendDeliveries(c.get("db"), c.get("tenantId"), c.get("userId"), ids);
    // Before the answer, so that the list the panel loads next shows how it went.
    await deliverSales(c.env, c.get("db"), c.get("tenantId"));
    const body: ErpDeliveriesChangedResponse = { changed };
    return c.json(body);
  })
  .post("/decide", validate("json", decideErpDeliveriesRequestSchema), async (c) => {
    const { ids, send } = c.req.valid("json");
    const changed = await decideDeliveries(c.get("db"), c.get("tenantId"), c.get("userId"), ids, send);
    // Before the answer, so that the list the panel loads next shows how it went.
    await deliverSales(c.env, c.get("db"), c.get("tenantId"));
    const body: ErpDeliveriesChangedResponse = { changed };
    return c.json(body);
  });
