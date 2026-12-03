import { schema } from "@ticketya/db";
import { eq } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { sha256Hex, timingSafeEqualHex } from "../lib/hash";
import type { AppEnv } from "../types";

/** Authenticates store agents with their connector token instead of a user session. */
export const requireAgent = createMiddleware<AppEnv>(async (c, next) => {
  const token = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
  const connectorId = c.req.param("connectorId");
  if (!token || !connectorId) {
    throw new HTTPException(401, { message: "Missing agent token" });
  }

  const connector = await c.get("db").query.connector.findFirst({
    where: eq(schema.connector.id, connectorId),
    columns: { id: true, tenantId: true, agentTokenHash: true, status: true },
  });
  if (!connector?.agentTokenHash || !timingSafeEqualHex(await sha256Hex(token), connector.agentTokenHash)) {
    throw new HTTPException(401, { message: "Invalid agent token" });
  }
  if (connector.status === "paused") {
    throw new HTTPException(409, { message: "Connector is paused" });
  }

  c.set("tenantId", connector.tenantId);
  c.set("connectorId", connector.id);
  await next();
});
