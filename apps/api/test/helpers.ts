import { exports } from "cloudflare:workers";
import type { OnboardingResponse } from "@ticketya/shared";

export const BASE = "https://app.test/api";
/** Must match `APP_URL` (Better Auth trusted origin). */
const ORIGIN = "http://localhost:3000";

/** Browser-like client: keeps the Better Auth cookies between requests. */
export class TestClient {
  private cookies = new Map<string, string>();

  async fetch(path: string, init: RequestInit & { json?: unknown } = {}): Promise<Response> {
    const { json, ...rest } = init;
    const headers = new Headers(rest.headers);
    // An empty `origin` header sends none.
    if (!headers.has("origin")) headers.set("origin", ORIGIN);
    if (headers.get("origin") === "") headers.delete("origin");
    if (this.cookies.size > 0) {
      headers.set("cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    if (json !== undefined) headers.set("content-type", "application/json");
    const response = await exports.default.fetch(`${BASE}${path}`, {
      ...rest,
      headers,
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const index = pair?.indexOf("=") ?? -1;
      if (!pair || index < 0) continue;
      this.cookies.set(pair.slice(0, index), pair.slice(index + 1));
    }
    return response;
  }

  async json<T>(path: string, init: RequestInit & { json?: unknown } = {}, status = 200): Promise<T> {
    const response = await this.fetch(path, init);
    const body = await response.text();
    if (response.status !== status) {
      throw new Error(`${init.method ?? "GET"} ${path}: expected ${status}, got ${response.status}: ${body}`);
    }
    return JSON.parse(body) as T;
  }
}

/** Signs a new user up through Better Auth (email + password). */
export async function signUp(name = "Owner") {
  const client = new TestClient();
  const email = `owner-${crypto.randomUUID()}@example.com`;
  const { user } = await client.json<{ user: { id: string } }>("/auth/sign-up/email", {
    method: "POST",
    json: { email, password: "correct-horse-battery", name },
  });
  return { client, userId: user.id, email };
}

/** Owner with an organization (made active by `organization.create`), not onboarded yet. */
export async function createOwner(name = "Owner") {
  const owner = await signUp(name);
  const slug = `shop-${crypto.randomUUID()}`;
  const organization = await owner.client.json<{ id: string }>("/auth/organization/create", {
    method: "POST",
    json: { name: "Hardware Store", slug },
  });
  return { ...owner, tenantId: organization.id };
}

/** Owner whose tenant went through `POST /admin/onboarding`. */
export async function createOnboardedOwner(name = "Owner") {
  const owner = await createOwner(name);
  const onboarding = await owner.client.json<OnboardingResponse>(
    "/v1/admin/onboarding",
    { method: "POST", json: { businessName: "Ferretería El Tornillo", ruc: "20123456789", phone: "987654321" } },
    201,
  );
  return { ...owner, onboarding };
}

/** Activates a register through the admin API and returns its device token. */
export async function activateDevice(client: TestClient, registerId: string): Promise<string> {
  const { deviceToken } = await client.json<{ deviceToken: string }>(`/v1/admin/registers/${registerId}/activate`, {
    method: "POST",
  });
  return deviceToken;
}

/** Fetch as a registered device. */
export function deviceFetch(token: string, path: string, init: RequestInit & { json?: unknown } = {}) {
  const { json, ...rest } = init;
  const headers = new Headers(rest.headers);
  headers.set("authorization", `Bearer ${token}`);
  if (json !== undefined) headers.set("content-type", "application/json");
  return exports.default.fetch(`${BASE}${path}`, {
    ...rest,
    headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
}

/** The database, counting the rows its Drizzle selects read. */
export function countReads(db: D1Database): { DB: D1Database; reads: () => number } {
  let read = 0;
  const count = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, key) {
        if (key === "bind") return (...values: unknown[]) => count(target.bind(...values));
        if (key === "raw") {
          return async () => {
            const { meta } = await target.all();
            read += meta.rows_read;
            return target.raw();
          };
        }
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  const DB = new Proxy(db, {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (key !== "prepare") return typeof value === "function" ? value.bind(target) : value;
      return (query: string) => (query.startsWith("select") ? count(target.prepare(query)) : target.prepare(query));
    },
  });
  return { DB, reads: () => read };
}
