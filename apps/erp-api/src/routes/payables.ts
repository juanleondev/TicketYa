import { Hono } from "hono";
import { validate } from "../lib/validator";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import { type PayablesResponse, payableListQuerySchema } from "../schemas/payables";
import { listPayables } from "../services/payables";
import type { AppEnv } from "../types";

export const payableRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .get("/", requireRole("warehouse", "accountant"), validate("query", payableListQuerySchema), async (c) => {
    const body: PayablesResponse = await listPayables(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("query"),
    );
    return c.json(body);
  });
