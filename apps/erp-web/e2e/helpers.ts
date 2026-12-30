import { randomUUID } from "node:crypto";
import { test as base, expect, type FullConfig, type Page } from "@playwright/test";
import { DEV_SESSION_HEADER, type Role, type Session } from "@ticketya/erp-api/session";
import { DEV_SESSION_COOKIE, encodeDevSession } from "../src/lib/dev-session";

export const COMPANY = { ruc: "20999999991", legalName: "Ferretería Prueba S.A.C." };

const API = "http://127.0.0.1:8788";

export interface Tenant {
  id: string;
  /** Signs the browser in with those roles. */
  signIn: (...roles: Role[]) => Promise<void>;
  /** The same, but only in those branches. */
  signInAt: (branches: string[], ...roles: Role[]) => Promise<void>;
  /** Signs the browser in as the owner of another business. */
  signInElsewhere: () => Promise<void>;
  /** Sends a write to the real API as the owner, and gives back what it answers. */
  write: <T>(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, data?: unknown) => Promise<T>;
  /** What the real API answers to the owner. */
  read: <T = unknown>(path: string) => Promise<T>;
}

/** `database_id` of the local D1 in apps/api/wrangler.jsonc. */
const TICKETYA_DB = "00000000-0000-0000-0000-000000000000";

/** Writes in the database of TicketYa, which has no endpoint for what the tests need. */
export async function ticketyaSql(config: FullConfig, sql: string): Promise<void> {
  const url = `${config.metadata.ticketyaUrl}/cdn-cgi/local/explorer/api/d1/database/${TICKETYA_DB}/raw`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sql }),
  });
  const text = await response.text();
  if (!response.ok || JSON.parse(text).success !== true) throw new Error(`${response.status}: ${text}`);
}

/**
 * The business and its stores in TicketYa: a development session does not make them. Written through
 * the local explorer of its `wrangler dev`, since another process on the file makes it fail.
 */
export async function addTicketyaStores(config: FullConfig, tenant: Tenant, names: string[]): Promise<string[]> {
  const stores = names.map((name) => ({ id: randomUUID(), name }));
  const values = stores.map(({ id, name }) => `('${id}', '${tenant.id}', '${name}', 0, 0)`).join(", ");
  const sql = `INSERT INTO organization (id, name, slug, created_at) VALUES ('${tenant.id}', 'Prueba', '${tenant.id}', 0);
    INSERT INTO store (id, tenant_id, name, created_at, updated_at) VALUES ${values}`;
  await ticketyaSql(config, sql);
  return stores.map(({ id }) => id);
}

/** `tenant`: a business nobody else uses, since rows cannot be deleted. Signed in as its owner. */
export const test = base.extend<{ tenant: Tenant }>({
  tenant: async ({ context, request, baseURL }, use) => {
    const id = `e2e-${randomUUID()}`;
    const session = (roles: Role[], branches: Session["branches"] = "all") =>
      encodeDevSession({ tenantId: id, user: { id: `user-${roles.join("-")}`, name: "Rosa Peña" }, roles, branches });
    const headers = { [DEV_SESSION_HEADER]: session(["owner"]) };
    const signIn = (value: string) => context.addCookies([{ name: DEV_SESSION_COOKIE, value, url: baseURL }]);
    const tenant: Tenant = {
      id,
      signIn: (...roles) => signIn(session(roles)),
      signInAt: (branches, ...roles) => signIn(session(roles, branches)),
      signInElsewhere: () => {
        const other = { tenantId: `e2e-${randomUUID()}`, user: { id: "other", name: "Otro Dueño" }, roles: ["owner"] };
        return context.addCookies([
          { name: DEV_SESSION_COOKIE, value: encodeDevSession(other as never), url: baseURL },
        ]);
      },
      write: async (method, path, data) => {
        const response = await request.fetch(`${API}${path}`, {
          method,
          data,
          headers: { ...headers, "Idempotency-Key": randomUUID() },
        });
        expect(response.ok(), await response.text()).toBe(true);
        return response.status() === 204 ? undefined : response.json();
      },
      read: async (path) => {
        const response = await request.get(`${API}${path}`, { headers });
        expect(response.ok()).toBe(true);
        return response.json();
      },
    };
    await tenant.signIn("owner");
    await use(tenant);
  },
});

// Data is refreshed when the window gets the focus back, once it is 30 seconds old.
export async function comeBack(page: Page) {
  await page.clock.fastForward(31_000);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
}

/** Leaves a form with something typed, which asks first. */
export const leaveUnsaved = (page: Page) => page.getByRole("button", { name: "Salir sin guardar" }).click();

export { expect };
