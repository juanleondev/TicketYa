import { Hono } from "hono";
import { validate } from "../lib/validator";
import { requireBranch } from "../middleware/branch";
import { requireRole } from "../middleware/session";
import {
  type AgingResponse,
  agingQuerySchema,
  type StatementResponse,
  statementQuerySchema,
} from "../schemas/receivables";
import { getStatement, listAging } from "../services/receivable-reports";
import type { AppEnv } from "../types";

export const receivableRoutes = new Hono<AppEnv>()
  .use(requireBranch)
  .use(requireRole("sales", "accountant"))
  .get("/statement", validate("query", statementQuerySchema), async (c) => {
    const body: StatementResponse = await getStatement(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("query"),
    );
    return c.json(body);
  })
  .get("/aging", validate("query", agingQuerySchema), async (c) => {
    const body: AgingResponse = await listAging(
      c.get("db"),
      c.get("tenantId"),
      c.get("branches"),
      c.req.valid("query"),
    );
    return c.json(body);
  });
