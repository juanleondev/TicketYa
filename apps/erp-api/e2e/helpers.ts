import { randomUUID } from "node:crypto";
import { type APIRequestContext, type APIResponse, test as base, expect } from "@playwright/test";
import { DEV_SESSION_HEADER, type Role, type Session } from "../src/lib/session";

/** A tenant nobody else uses: rows cannot be deleted, so tests never share one. */
export const newTenantId = () => `e2e-${randomUUID()}`;

export function sessionHeaders(tenantId: string, ...roles: Role[]): Record<string, string> {
  const session: Session = { tenantId, user: { id: `user-${roles.join("-")}`, name: "Rosa Peña" }, roles };
  return { [DEV_SESSION_HEADER]: encodeURIComponent(JSON.stringify(session)) };
}

type NewClient = (tenantId: string, ...roles: Role[]) => Promise<APIRequestContext>;

/** `newClient(tenantId, "sales")`: requests signed in with those roles. `request` has no session. */
export const test = base.extend<{ newClient: NewClient }>({
  newClient: async ({ playwright, baseURL }, use) => {
    const clients: APIRequestContext[] = [];
    await use(async (tenantId, ...roles) => {
      const client = await playwright.request.newContext({
        baseURL,
        extraHTTPHeaders: sessionHeaders(tenantId, ...roles),
      });
      clients.push(client);
      return client;
    });
    await Promise.all(clients.map((client) => client.dispose()));
  },
});

export { type APIRequestContext, expect };

export const COMPANY = { ruc: "20999999991", legalName: "Ferretería Prueba S.A.C." };

/** A tenant with its company, and its owner. */
export async function createCompany(newClient: NewClient) {
  const tenantId = newTenantId();
  const owner = await newClient(tenantId, "owner");
  const response = await owner.post("/api/v1/company", { data: COMPANY });
  expect(response.status()).toBe(201);
  return { tenantId, owner, company: (await response.json()).company };
}

/** The same with two branches: anything kept per branch is tested with both. */
export async function createTwoBranches(newClient: NewClient) {
  const tenant = await createCompany(newClient);
  const response = await tenant.owner.post("/api/v1/branches", { data: { name: "Norte", establishmentCode: "0001" } });
  expect(response.status()).toBe(201);
  const { branches } = await (await tenant.owner.get("/api/v1/branches")).json();
  const [main, north] = branches;
  return { ...tenant, main, north };
}

/** Status and `error` of a response that should fail. */
export async function errorOf(response: APIResponse) {
  return [response.status(), (await response.json()).error];
}
