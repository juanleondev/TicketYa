import { Hono } from "hono";
import { validate } from "../lib/validator";
import { requireRole } from "../middleware/session";
import { type AuditLogResponse, auditLogQuerySchema } from "../schemas/audit-log";
import { listAuditLog } from "../services/audit-log";
import type { AppEnv } from "../types";

export const auditLogRoutes = new Hono<AppEnv>().get(
  "/",
  requireRole("owner"),
  validate("query", auditLogQuerySchema),
  async (c) => {
    const body: AuditLogResponse = await listAuditLog(c.get("db"), c.get("tenantId"), c.req.valid("query"));
    return c.json(body);
  },
);
