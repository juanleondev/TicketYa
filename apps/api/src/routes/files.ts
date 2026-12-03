import { Hono } from "hono";
import { fail } from "../lib/errors";
import { requireDeviceOrAdmin } from "../middleware/device";
import { logoKey } from "../services/tenant";
import type { AppEnv } from "../types";

/** Tenant files: the logo is read by devices (cached for offline tickets) and the admin panel. */
export const fileRoutes = new Hono<AppEnv>().get("/logo", requireDeviceOrAdmin, async (c) => {
  const object = await c.env.FILES.get(logoKey(c.get("tenantId")));
  if (!object) fail(404, "El negocio no tiene logo.");
  return c.body(object.body, 200, {
    "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
    // Clients key their cache on `logoVersion` from the settings.
    "Cache-Control": "no-cache",
  });
});
