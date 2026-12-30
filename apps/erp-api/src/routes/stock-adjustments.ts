import { Hono } from "hono";
import { validate } from "../lib/validator";
import { write } from "../lib/write";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import { idParamSchema } from "../schemas/fields";
import {
  type AdjustmentResponse,
  type AdjustmentsResponse,
  adjustmentListQuerySchema,
  type CreateAdjustmentResponse,
  createAdjustmentRequestSchema,
} from "../schemas/stock-adjustments";
import { createAdjustment, getAdjustment, listAdjustments } from "../services/stock-adjustments";
import type { AppEnv } from "../types";

/** They are never changed: a mistake is corrected with the opposite one. */
export const stockAdjustmentRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .get("/", validate("query", adjustmentListQuerySchema), async (c) => {
    const query = c.req.valid("query");
    const body: AdjustmentsResponse = await listAdjustments(c.get("db"), c.get("tenantId"), c.get("branches"), query);
    return c.json(body);
  })
  .get("/:id", validate("param", idParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const body: AdjustmentResponse = {
      adjustment: await getAdjustment(c.get("db"), c.get("tenantId"), c.get("branches"), id),
    };
    return c.json(body);
  })
  .post("/", requireRole("warehouse"), validate("json", createAdjustmentRequestSchema), async (c) => {
    const body = await write<CreateAdjustmentResponse>(c, (w) => createAdjustment(w, c.req.valid("json")), {
      requireKey: true,
    });
    return c.json(body, 201);
  });
