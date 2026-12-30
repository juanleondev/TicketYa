import { schema } from "@ticketya/db";
import type { AdminMeResponse, OnboardingResponse } from "@ticketya/shared";
import { onboardingRequestSchema } from "@ticketya/shared";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { validate } from "../../lib/validator";
import { startConnectorSync } from "../../services/connectors";
import { findSettings, onboardTenant } from "../../services/tenant";
import type { AppEnv } from "../../types";

/** Current admin and first-run onboarding. */
export const accountRoutes = new Hono<AppEnv>()
  .get("/me", async (c) => {
    const db = c.get("db");
    const tenantId = c.get("tenantId");
    const [organization, settings] = await Promise.all([
      db.query.organization.findFirst({ where: eq(schema.organization.id, tenantId), columns: { name: true } }),
      findSettings(db, tenantId),
    ]);
    const body: AdminMeResponse = {
      user: c.get("user"),
      tenantId,
      organizationName: organization?.name ?? "",
      role: c.get("role"),
      onboarded: settings !== undefined,
      // The sign-in, not the home page: a tab of the ERP may have been left open with another account.
      erpUrl: settings?.erpEnabledAt ? `${c.env.ERP_APP_URL}/api/auth/login` : null,
    };
    return c.json(body);
  })
  .post("/onboarding", validate("json", onboardingRequestSchema), async (c) => {
    const db = c.get("db");
    const { connector, ...result } = await onboardTenant(db, c.get("tenantId"), c.req.valid("json"));
    // First mock catalog sync so the POS has products right away; the cron retries if it fails.
    try {
      await startConnectorSync(c.env, db, connector);
    } catch (error) {
      console.error("Initial catalog sync failed", { tenantId: result.tenantId, error });
    }
    const body: OnboardingResponse = result;
    return c.json(body, 201);
  });
