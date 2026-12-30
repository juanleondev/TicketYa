import { randomUUID } from "node:crypto";
import { test as base, expect } from "@playwright/test";
import { DEV_SESSION_HEADER, type Role } from "@ticketya/erp-api/session";
import { DEV_SESSION_COOKIE, encodeDevSession } from "../src/lib/dev-session";

export const COMPANY = { ruc: "20999999991", legalName: "Ferretería Prueba S.A.C." };

export interface Tenant {
  id: string;
  /** Signs the browser in with those roles. */
  signIn: (...roles: Role[]) => Promise<void>;
  /** Signs the browser in as the owner of another business. */
  signInElsewhere: () => Promise<void>;
  /** Sends a write to the real API as the owner, and gives back what it answers. */
  write: <T>(method: "POST" | "PATCH" | "DELETE", path: string, data?: unknown) => Promise<T>;
}

/** `tenant`: a business nobody else uses, since rows cannot be deleted. Signed in as its owner. */
export const test = base.extend<{ tenant: Tenant }>({
  tenant: async ({ context, request, baseURL }, use) => {
    const id = `e2e-${randomUUID()}`;
    const session = (...roles: Role[]) =>
      encodeDevSession({ tenantId: id, user: { id: `user-${roles.join("-")}`, name: "Rosa Peña" }, roles });
    const tenant: Tenant = {
      id,
      signIn: (...roles) => context.addCookies([{ name: DEV_SESSION_COOKIE, value: session(...roles), url: baseURL }]),
      signInElsewhere: () => {
        const other = { tenantId: `e2e-${randomUUID()}`, user: { id: "other", name: "Otro Dueño" }, roles: ["owner"] };
        return context.addCookies([
          { name: DEV_SESSION_COOKIE, value: encodeDevSession(other as never), url: baseURL },
        ]);
      },
      write: async (method, path, data) => {
        const response = await request.fetch(`http://127.0.0.1:8788${path}`, {
          method,
          data,
          headers: { [DEV_SESSION_HEADER]: session("owner"), "Idempotency-Key": randomUUID() },
        });
        expect(response.ok(), await response.text()).toBe(true);
        return response.status() === 204 ? undefined : response.json();
      },
    };
    await tenant.signIn("owner");
    await use(tenant);
  },
});

export { expect };
