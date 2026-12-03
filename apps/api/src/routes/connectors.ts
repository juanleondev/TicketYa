import type { IngestResponse } from "@ticketya/shared";
import { ingestBatchSchema } from "@ticketya/shared";
import { Hono } from "hono";
import { validate } from "../lib/validator";
import { requireAgent } from "../middleware/agent";
import type { AppEnv, IngestMessage } from "../types";

export const connectorRoutes = new Hono<AppEnv>().post(
  "/:connectorId/ingest",
  requireAgent,
  validate("json", ingestBatchSchema),
  async (c) => {
    const message: IngestMessage = {
      tenantId: c.get("tenantId"),
      connectorId: c.get("connectorId"),
      batch: c.req.valid("json"),
    };
    await c.env.INGEST_QUEUE.send(message);
    const body: IngestResponse = { queued: message.batch.products.length };
    return c.json(body, 202);
  },
);
