import { createMiddleware } from "hono/factory";
import { fail } from "../lib/errors";
import { bearerToken } from "../lib/tokens";
import { findCompanionByToken } from "../services/companion";
import type { AppEnv } from "../types";

const UNLINKED = "Este celular ya no está vinculado. Vuelve a vincularlo desde la caja.";

/**
 * Linked phone routes: `Authorization: Bearer <companionToken>` of a live link
 * whose register is active. Sets `tenantId`, `registerId`, `storeId`, `companionLinkId`.
 */
export const requireCompanion = createMiddleware<AppEnv>(async (c, next) => {
  const token = bearerToken(c.req.header("authorization"));
  if (!token) fail(401, UNLINKED);
  const link = await findCompanionByToken(c.get("db"), token);
  if (!link) fail(401, UNLINKED);
  c.set("tenantId", link.tenantId);
  c.set("registerId", link.registerId);
  c.set("storeId", link.storeId);
  c.set("companionLinkId", link.id);
  c.set("companionExpiresAt", link.expiresAt);
  await next();
});
