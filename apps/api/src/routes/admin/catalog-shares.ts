import type { CatalogSharesResponse, ShareInviteResponse, ShareLookupResponse } from "@ticketya/shared";
import { shareCodeRequestSchema } from "@ticketya/shared";
import type { Context } from "hono";
import { Hono } from "hono";
import { fail } from "../../lib/errors";
import { validate } from "../../lib/validator";
import { acceptInvite, createInvite, listShares, lookupInvite, revokeShare } from "../../services/catalog-shares";
import type { AppEnv } from "../../types";

/** Showing prices to another business is the owner's decision, not an administrator's. */
function requireOwner(c: Context<AppEnv>): void {
  const roles = c.get("role").split(",");
  if (!roles.some((role) => role.trim() === "owner")) fail(403, "Solo el dueño puede compartir el catálogo.");
}

export const catalogShareRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const body: CatalogSharesResponse = { shares: await listShares(c.get("db"), c.get("tenantId")) };
    return c.json(body);
  })
  .post("/invites", async (c) => {
    requireOwner(c);
    const body: ShareInviteResponse = await createInvite(c.get("db"), c.get("tenantId"), c.get("userId"));
    return c.json(body, 201);
  })
  .post("/lookup", validate("json", shareCodeRequestSchema), async (c) => {
    requireOwner(c);
    const businessName = await lookupInvite(c.get("db"), c.get("tenantId"), c.req.valid("json").code);
    const body: ShareLookupResponse = { businessName };
    return c.json(body);
  })
  .post("/accept", validate("json", shareCodeRequestSchema), async (c) => {
    requireOwner(c);
    const db = c.get("db");
    await acceptInvite(db, c.get("tenantId"), c.get("userId"), c.req.valid("json").code);
    const body: CatalogSharesResponse = { shares: await listShares(db, c.get("tenantId")) };
    return c.json(body);
  })
  // Any administrator can stop sharing.
  .delete("/:id", async (c) => {
    const db = c.get("db");
    await revokeShare(db, c.get("tenantId"), c.get("userId"), c.req.param("id"));
    const body: CatalogSharesResponse = { shares: await listShares(db, c.get("tenantId")) };
    return c.json(body);
  });
