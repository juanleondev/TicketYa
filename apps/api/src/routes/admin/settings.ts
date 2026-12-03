import type { SettingsResponse } from "@ticketya/shared";
import { logoUploadFormSchema, updateSettingsRequestSchema } from "@ticketya/shared";
import { Hono } from "hono";
import { validate } from "../../lib/validator";
import { getSettings, logoKey, setLogoKey, toAdminSettings, updateSettings } from "../../services/tenant";
import type { AppEnv } from "../../types";

const settingsBody = (row: Parameters<typeof toAdminSettings>[0]): SettingsResponse => ({
  settings: toAdminSettings(row),
});

/** Business data, ticket layout and logo. */
export const settingsRoutes = new Hono<AppEnv>()
  .get("/", async (c) => c.json(settingsBody(await getSettings(c.get("db"), c.get("tenantId")))))
  .patch("/", validate("json", updateSettingsRequestSchema), async (c) => {
    const row = await updateSettings(c.get("db"), c.get("tenantId"), c.req.valid("json"));
    return c.json(settingsBody(row));
  })
  .post("/logo", validate("form", logoUploadFormSchema), async (c) => {
    const db = c.get("db");
    const tenantId = c.get("tenantId");
    await getSettings(db, tenantId);
    const { file } = c.req.valid("form");
    const key = logoKey(tenantId);
    await c.env.FILES.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } });
    return c.json(settingsBody(await setLogoKey(db, tenantId, key)));
  })
  .delete("/logo", async (c) => {
    const db = c.get("db");
    const tenantId = c.get("tenantId");
    await getSettings(db, tenantId);
    await c.env.FILES.delete(logoKey(tenantId));
    return c.json(settingsBody(await setLogoKey(db, tenantId, null)));
  });
