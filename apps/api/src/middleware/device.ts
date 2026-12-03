import { schema } from "@ticketya/db";
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { fail } from "../lib/errors";
import { sha256Hex } from "../lib/hash";
import { bearerToken } from "../lib/tokens";
import type { AppEnv } from "../types";
import { authenticateAdmin } from "./admin";

/** Looks the register up by the SHA-256 of its device token. Sets `tenantId`, `registerId`, `storeId`. */
async function authenticateDevice(c: Context<AppEnv>, token: string): Promise<void> {
  const reg = await c.get("db").query.register.findFirst({
    where: eq(schema.register.deviceTokenHash, await sha256Hex(token)),
    columns: { id: true, tenantId: true, storeId: true, active: true },
  });
  if (!reg?.active) fail(401, "Dispositivo no autorizado. Actívalo desde Cajas en el panel de administración.");
  c.set("tenantId", reg.tenantId);
  c.set("registerId", reg.id);
  c.set("storeId", reg.storeId);
}

/** POS routes: `Authorization: Bearer <deviceToken>` of an active register. */
export const requireDevice = createMiddleware<AppEnv>(async (c, next) => {
  const token = bearerToken(c.req.header("authorization"));
  if (!token) fail(401, "Dispositivo no autorizado. Actívalo desde Cajas en el panel de administración.");
  await authenticateDevice(c, token);
  await next();
});

/** Device token when an `Authorization` header is present, otherwise the admin session. */
export const requireDeviceOrAdmin = createMiddleware<AppEnv>(async (c, next) => {
  const token = bearerToken(c.req.header("authorization"));
  if (token) await authenticateDevice(c, token);
  else await authenticateAdmin(c);
  await next();
});
