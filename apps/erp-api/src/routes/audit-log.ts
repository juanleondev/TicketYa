import { Hono } from "hono";
import { validate } from "../lib/validator";
import { requireRole } from "../middleware/session";
import { type AuditLogResponse, auditLogQuerySchema, searchAuditLogRequestSchema } from "../schemas/audit-log";
import { listAuditLog } from "../services/audit-log";
import type { AppEnv } from "../types";

export const auditLogRoutes = new Hono<AppEnv>()
  .use(requireRole("owner"))
  .get("/", validate("query", auditLogQuerySchema), async (c) => {
    const body: AuditLogResponse = await listAuditLog(c.get("db"), c.get("tenantId"), c.req.valid("query"));
    return c.json(body);
  })
  .post("/search", validate("json", searchAuditLogRequestSchema), async (c) => {
    const body: AuditLogResponse = await listAuditLog(c.get("db"), c.get("tenantId"), c.req.valid("json"));
    return c.json(body);
  });
