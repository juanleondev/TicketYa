import { env } from "cloudflare:workers";
import { createDb, schema } from "@ticketya/db";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { createOnboardedOwner } from "./helpers";

/** 1x1 PNG. */
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="),
  (char) => char.charCodeAt(0),
);

// What a form on another page can send without asking: no JSON, and the cookie goes along when
// that page is under the same workers.dev subdomain.
it.each(["https://ticketya-web-pr-1.jjleoncamilo.workers.dev", "http://localhost:3001", "null", ""])(
  "refuses admin writes from the origin %j",
  async (origin) => {
    const { client, onboarding } = await createOnboardedOwner();
    const db = createDb(env.DB);
    const headers = { origin };
    const form = new FormData();
    form.set("file", new File([PNG], "logo.png", { type: "image/png" }));

    const activate = `/v1/admin/registers/${onboarding.registerId}/activate`;
    const statuses = [
      (await client.fetch("/v1/admin/settings/logo", { method: "POST", headers, body: form })).status,
      (await client.fetch(activate, { method: "POST", headers })).status,
      (await client.fetch("/v1/admin/settings", { method: "PATCH", headers, json: { businessName: "X" } })).status,
    ];
    expect(statuses).toEqual([403, 403, 403]);

    const settings = await db.query.tenantSettings.findFirst({
      where: eq(schema.tenantSettings.tenantId, onboarding.tenantId),
    });
    expect(settings).toMatchObject({ logoKey: null, businessName: "Ferretería El Tornillo" });
    const register = await db.query.register.findFirst({ where: eq(schema.register.id, onboarding.registerId) });
    expect(register?.deviceTokenHash).toBeNull();

    // Reading is not affected, nor is the app itself.
    expect((await client.fetch("/v1/admin/me", { headers })).status).toBe(200);
    expect((await client.fetch(activate, { method: "POST" })).status).toBe(200);
  },
);
