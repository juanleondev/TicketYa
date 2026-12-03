import { zValidator } from "@hono/zod-validator";
import { ingestBatchSchema } from "@ticketya/shared";
import { Hono } from "hono";
import { requireAgent } from "../middleware/agent";
import type { AppEnv, IngestMessage } from "../types";

export const connectorRoutes = new Hono<AppEnv>().post(
  "/:connectorId/ingest",
  requireAgent,
  zValidator("json", ingestBatchSchema),
  async (c) => {
    const message: IngestMessage = {
      tenantId: c.get("tenantId"),
      connectorId: c.get("connectorId"),
      batch: c.req.valid("json"),
    };
    await c.env.INGEST_QUEUE.send(message);
    return c.json({ queued: message.batch.products.length }, 202);
  },
);
