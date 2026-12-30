import { randomUUID } from "node:crypto";
import type { APIRequestContext, APIResponse, FullConfig } from "@playwright/test";
import { test as base, COMPANY, expect } from "./helpers";

export const TICKETYA_APP = "http://localhost:3000";
export const ERP_APP = "http://localhost:3001";
export const PASSWORD = "correct-horse-battery";

/** Someone with a TicketYa account, in their own browser: `pos` and `erp` keep separate cookies. */
export interface Person {
  id: string;
  email: string;
  pos: APIRequestContext;
  erp: APIRequestContext;
}

export interface Business {
  tenantId: string;
  owner: Person;
}

export function location(response: APIResponse): URL {
  expect([302, 303]).toContain(response.status());
  return new URL(response.headers().location ?? "", ERP_APP);
}

/** First step in the ERP and the trip to TicketYa: the URL it sends the browser back to, or its refusal. */
export async function authorize({ erp, pos }: Person): Promise<APIResponse> {
  const target = location(await erp.get("/api/auth/login", { maxRedirects: 0 }));
  expect(target.origin).toBe(TICKETYA_APP);
  return pos.get(target.pathname + target.search, { maxRedirects: 0 });
}

/** The whole sign-in, following each redirect as a browser does. */
export async function signIn(person: Person): Promise<void> {
  const callback = location(await authorize(person));
  expect(callback.origin).toBe(ERP_APP);
  const done = await person.erp.get(callback.pathname + callback.search, { maxRedirects: 0 });
  expect(location(done).href).toBe(`${ERP_APP}/?signed-in=1`);
}

/** `database_id` of the local D1 in apps/api/wrangler.jsonc. */
const TICKETYA_DB = "00000000-0000-0000-0000-000000000000";

/**
 * Returns the answer as text. TicketYa has no endpoint for these, on purpose: they are done in its database, through the local
 * explorer of its own `wrangler dev`. Any other process that writes to the file, as
 * `wrangler d1 execute` does, makes the running Worker fail with SQLITE_BUSY from time to time.
 */
export async function ticketyaSql(config: FullConfig, sql: string): Promise<unknown[][]> {
  const url = `${config.metadata.ticketyaUrl}/cdn-cgi/local/explorer/api/d1/database/${TICKETYA_DB}/raw`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sql }),
  });
  const text = await response.text();
  if (!response.ok || JSON.parse(text).success !== true) throw new Error(`${response.status}: ${text}`);
  return JSON.parse(text).result?.[0]?.results?.rows ?? [];
}

interface Fixtures {
  /** A new account, with no business. */
  newPerson: (name: string) => Promise<Person>;
  /** A business with its owner; `erp: false` leaves the ERP off, as it is by default. */
  newBusiness: (options?: { erp?: boolean }) => Promise<Business>;
  /** Someone else of the business, with an account. */
  newMember: (business: Business, role?: "admin" | "member") => Promise<Person>;
}

export const test = base.extend<Fixtures>({
  newPerson: async ({ playwright, baseURL }, use, info) => {
    const contexts: APIRequestContext[] = [];
    const context = async (url: string | undefined, origin: string) => {
      const created = await playwright.request.newContext({ baseURL: url, extraHTTPHeaders: { Origin: origin } });
      contexts.push(created);
      return created;
    };
    await use(async (name) => {
      const pos = await context(info.config.metadata.ticketyaUrl, TICKETYA_APP);
      const erp = await context(baseURL, ERP_APP);
      const email = `${randomUUID()}@example.com`;
      const response = await pos.post("/api/auth/sign-up/email", { data: { name, email, password: PASSWORD } });
      expect(response.status()).toBe(200);
      return { id: (await response.json()).user.id, email, pos, erp };
    });
    await Promise.all(contexts.map((created) => created.dispose()));
  },

  newBusiness: async ({ newPerson }, use, info) => {
    await use(async ({ erp = true } = {}) => {
      const owner = await newPerson("Rosa Peña");
      const created = await owner.pos.post("/api/auth/organization/create", {
        data: { name: "Ferretería Prueba", slug: randomUUID() },
      });
      expect(created.status()).toBe(200);
      const tenantId = (await created.json()).id;
      const onboarded = await owner.pos.post("/api/v1/admin/onboarding", {
        data: { businessName: "Ferretería Prueba" },
      });
      expect(onboarded.status()).toBe(201);
      if (erp) await setErp(info.config, tenantId, true);
      return { tenantId, owner };
    });
  },

  newMember: async ({ newPerson }, use, info) => {
    await use(async ({ tenantId }, role = "member") => {
      const person = await newPerson("Luis Soto");
      const values = [randomUUID(), tenantId, person.id, role].map((value) => `'${value}'`).join(", ");
      await ticketyaSql(
        info.config,
        `INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (${values}, 0)`,
      );
      const active = await person.pos.post("/api/auth/organization/set-active", { data: { organizationId: tenantId } });
      expect(active.status()).toBe(200);
      return person;
    });
  },
});

export async function setErp(config: FullConfig, tenantId: string, enabled: boolean): Promise<void> {
  const value = enabled ? "unixepoch() * 1000" : "NULL";
  await ticketyaSql(config, `UPDATE tenant_settings SET erp_enabled_at = ${value} WHERE tenant_id = '${tenantId}'`);
}

/** The owner signed in to the ERP, with the company registered. */
export async function openErp({ owner }: Business): Promise<void> {
  await signIn(owner);
  expect((await owner.erp.post("/api/v1/company", { data: COMPANY })).status()).toBe(201);
}

export { expect };
